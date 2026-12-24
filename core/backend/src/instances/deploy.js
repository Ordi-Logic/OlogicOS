/**
 * Déploiement d'applications sur une machine déclarée (Docker, Linux/SSH, nouveau LXC, Windows) à partir d'une recette : celle
 * d'un module (`deploy` dans module.json) ou celle fournie par le catalogue d'applications. Le cœur l'exécute, attend que le
 * service réponde, puis, si le module lié est chargé et que l'appelant le demande, crée l'instance (secrets générés chiffrés) ;
 * sinon les secrets générés vont au coffre de l'appelant. Le cœur reste agnostique. Codes d'échec génériques ; jamais de secret
 * dans le journal, l'audit ni la vue publique d'un déploiement.
 */
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { shq, createDeployLog, DeployError } from '../deploy-common.js';
import { canSee } from '../auth/ownership.js';
import { canAccessModule } from '../auth/access.js';
import { createLxcSteps } from './deploy-lxc.js';
import { createComposeSteps } from './deploy-compose.js';
import { createWindowsSteps, installScript } from './deploy-windows.js';
import { render, renderDeep, sampleVars } from './deploy-render.js';

export { render };

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const SAFE_STRING = /^[A-Za-z0-9_.@:/ -]{0,100}$/;
const MAX_KEPT = 100;

/** Génère un secret aléatoire (alphabet sans caractère ambigu ni spécial : sûr en URI, shell et variable d'environnement). */
export function generateSecret(kind, length = 24) {
  const n = Math.min(64, Math.max(12, length | 0));
  const pick = (set, b) => set[b % set.length];
  const U = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; const L = 'abcdefghijkmnopqrstuvwxyz'; const D = '23456789';
  const bytes = randomBytes(n);
  const chars = Array.from(bytes, (b) => ALPHA[b % ALPHA.length]);
  // Complexité garantie (majuscule, minuscule, chiffre) : exigée par certains serveurs (SQL Server).
  const extra = randomBytes(6);
  [pick(U, extra[0]), pick(L, extra[1]), pick(D, extra[2])].forEach((c, i) => { chars[extra[3 + i] % n] = c; });
  chars[0] = pick(U, extra[3]); chars[1] = pick(L, extra[4]); chars[2] = pick(D, extra[5]);
  for (let i = n - 1; i > 0; i--) { const j = randomBytes(1)[0] % (i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

/** Sonde TCP (le service est-il joignable depuis le maître ?). */
export const tcpProbe = (host, port, timeoutMs = 2000) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: timeoutMs });
  const done = (ok) => { s.destroy(); resolve(ok); };
  s.once('connect', () => done(true)); s.once('timeout', () => done(false)); s.once('error', () => done(false));
});

/** Valide et complète les paramètres saisis selon `deploy.params` ; renvoie { values, errors }. */
export function resolveParams(recipe, input = {}) {
  const values = {}; const errors = [];
  const given = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  for (const p of recipe.params ?? []) {
    let v = given[p.key] ?? p.default;
    const bad = (m) => errors.push(`${p.key}: ${m}`);
    if (v === undefined || v === null || v === '') { if (p.required) bad('requis'); else if (p.type === 'boolean') v = false; else { values[p.key] = ''; continue; } }
    if (p.type === 'number') { v = Number(v); if (!Number.isFinite(v) || (p.min != null && v < p.min) || (p.max != null && v > p.max)) { bad('nombre invalide'); continue; } }
    else if (p.type === 'boolean') { v = v === true || v === 'true'; if (p.consent && v !== true) bad('consentement requis'); }
    else if (p.type === 'select') { if (!(p.options ?? []).includes(String(v))) { bad('valeur non permise'); continue; } v = String(v); }
    else { v = String(v); let ok = SAFE_STRING.test(v); if (ok && p.pattern) { try { ok = new RegExp(p.pattern).test(v); } catch { ok = false; } } if (!ok) { bad('valeur invalide'); continue; } }
    values[p.key] = v;
  }
  for (const pt of recipe.docker?.ports ?? []) {
    const n = Number(values[pt.key]);
    if (!Number.isInteger(n) || n < 1 || n > 65535) errors.push(`${pt.key}: port invalide`);
  }
  return { values, errors };
}

/** La recette (méthode choisie) lit-elle les identifiants SSH de la cible (`{{ssh.*}}`) ? */
const usesSsh = (recipe, method) => JSON.stringify([recipe[method], recipe.instanceMap]).includes('{{ssh.');

/** Spécification de conteneur commune (Docker API et ligne `docker run`). */
export function containerSpec({ recipe, appId, name, vars, params }) {
  const d = recipe.docker;
  const env = Object.entries(d.env ?? {}).map(([k, v]) => `${k}=${render(v, vars)}`);
  const ports = (d.ports ?? []).map((p) => ({ container: p.container, protocol: p.protocol ?? 'tcp', host: Number(params[p.key]) }));
  const volumes = (d.volumes ?? []).map((v) => ({ name: `ologicos-${appId}-${slug(name)}-${v.name}`.slice(0, 120), path: v.path }));
  const command = (d.command ?? []).map((c) => String(render(c, vars)));
  return { image: `${d.image}:${render(d.tag, vars)}`, env, ports, volumes, command, container: `ologicos-${appId}-${slug(name) || 'inst'}`.slice(0, 63) };
}

/** Script `docker run` transmis sur stdin (il contient les secrets). */
export function dockerRunScript(spec) {
  const args = [
    '-d', '--name', spec.container, '--restart', 'unless-stopped', '--label', 'ologicos.deploy=true',
    ...spec.ports.flatMap((p) => ['-p', `${p.host}:${p.container}/${p.protocol}`]),
    ...spec.volumes.flatMap((v) => ['-v', `${v.name}:${v.path}`]),
    ...spec.env.flatMap((e) => ['-e', e]),
    spec.image, ...spec.command,
  ].map(shq).join(' ');
  // Script sur stdin : ni variables d'environnement ni mots de passe dans la ligne de commande de la session SSH.
  return `set -e\nif docker info >/dev/null 2>&1; then D=docker; else D="sudo -n docker"; fi\n$D pull ${shq(spec.image)}\n$D run ${args}\n`;
}

/** Script d'installation native transmis sur stdin (les commandes `setup` contiennent des secrets). */
export function nativeScript(n, vars) {
  const pk = (list) => list.map(shq).join(' ');
  // `preInstall` : lignes root exécutées avant les paquets (ajout d'un dépôt officiel), citées comme `setup`.
  const preInst = (f) => (f.preInstall ?? []).map((l) => `$S sh -c ${shq(render(l, vars, { quote: true }))}; `).join('');
  const install = [
    n.script ? `T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; curl -fsSL ${shq(n.script.url)} -o "$T/install.sh"; $S sh "$T/install.sh"` : '',
    !n.script && n.apt ? `if [ "$F" = apt ]; then ${preInst(n.apt)}$S env DEBIAN_FRONTEND=noninteractive apt-get update -qq; $S env DEBIAN_FRONTEND=noninteractive apt-get install -y ${pk(n.apt.packages)}; fi` : '',
    !n.script && n.dnf ? `if [ "$F" = dnf ]; then ${preInst(n.dnf)}if command -v dnf >/dev/null 2>&1; then $S dnf install -y ${pk(n.dnf.packages)}; else $S yum install -y ${pk(n.dnf.packages)}; fi; fi` : '',
    ...(n.services ?? []).map((u) => `$S systemctl enable --now ${shq(u)}`),
  ].filter(Boolean);
  const setup = (n.setup ?? []).map((l) => `$S sh -c ${shq(render(l, vars, { quote: true }))}`);
  // Script sur stdin : les secrets des commandes `setup` ne figurent jamais dans la ligne de commande de la session SSH.
  return `set -e\nif [ "$(id -u)" = 0 ]; then S=; else S="sudo -n"; fi\nif command -v apt-get >/dev/null 2>&1; then F=apt; else F=dnf; fi\n${install.join('\n')}\n${setup.length ? 'echo "[configuration]"\n' : ''}${setup.join('\n')}\n`;
}

export const METHODS = ['docker', 'compose', 'native', 'windows'];
export const methodsOf = (recipe) => METHODS.filter((m) => recipe?.[m]);
/** Méthodes possibles par type de cible, dans l'ordre de préférence (un LXC neuf préfère les paquets). */
const BY_KIND = { docker: ['docker', 'compose'], ssh: ['docker', 'compose', 'native'], lxc: ['native', 'docker', 'compose'], windows: ['windows'] };
const APP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function createInstanceDeployer({
  registry, instances, sshFederation, dockerFederation, connectors, emitProgress = () => {}, log = console,
  clock = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), probe = tcpProbe, generate = generateSecret,
  installTimeoutMs = 600_000, defaultReadyMs = 90_000, vault = null, license = null, sshWaitMs = 180_000,
}) {
  const running = new Set(); // une opération par cible + application
  const finished = new Set(); // abonnés à la fin d'un déploiement (historique du catalogue)
  const runs = new Map(); // id → { view, internal }
  const moduleRecipe = (moduleId) => {
    const e = registry.get(moduleId);
    if (!e || e.status !== 'loaded' || !e.manifest?.deploy) throw new DeployError('DEPLOY_UNSUPPORTED', 400);
    return e.manifest.deploy;
  };

  const lxc = createLxcSteps({ registry, instances, connectors, vault, license, sleep, sshWaitMs, installTimeoutMs });
  const compose = createComposeSteps({ registry, instances });
  const windows = createWindowsSteps({ registry, instances, installTimeoutMs, visible: (user, moduleId, i) => !user || (canAccessModule(user, moduleId) && canSee(user, i)) });

  /** Cibles visibles par l'appelant (`user === null` : système, non filtré), limitées à celles que la recette sait utiliser. Sans secret. */
  async function targets({ user = null, moduleId = null, recipe = moduleId ? moduleRecipe(moduleId) : null } = {}) {
    const has = (kind) => !recipe || BY_KIND[kind].some((m) => recipe[m]);
    const keep = async (t) => { if (!user) return true; const i = await instances.get(t.sourceInstanceId).catch(() => null); return !!i && canAccessModule(user, i.moduleId) && canSee(user, i); };
    const out = [];
    if (has('ssh')) for (const t of (await sshFederation.list({})).filter((x) => x.osType === 'linux')) if (await keep(t)) out.push({ kind: 'ssh', instanceId: t.sourceInstanceId, name: t.name, host: t.host, module: t.sourceModule });
    if (has('docker')) {
      const composeOnly = recipe && !recipe.docker ? compose.hosts() : null;
      for (const t of await dockerFederation.list()) if ((!composeOnly || composeOnly.has(t.sourceModule)) && await keep(t)) out.push({ kind: 'docker', instanceId: t.sourceInstanceId, name: t.name, host: t.host, module: t.sourceModule });
    }
    if (has('lxc')) out.push(...await lxc.targets({ user }));
    if (has('windows')) out.push(...await windows.targets({ user }));
    return out;
  }

  const publicView = (r) => ({ id: r.id, appId: r.appId, recipeId: r.recipeId, moduleId: r.moduleId, method: r.method, managed: r.managed, access: r.access, vault: r.vault, warning: r.warning, name: r.name, kind: r.kind, target: r.target, status: r.status, step: r.step, percent: r.percent, code: r.code, instanceId: r.instanceId, cleanable: r.cleanable, manual: r.manual ?? null, at: r.at, log: r.jlog.snapshot() });

  async function deployDocker({ target, spec, step, jlog, internal }) {
    let t;
    try { t = await dockerFederation.resolve(target.instanceId); } catch { throw new DeployError('NOT_FOUND', 404); }
    const { name: _n, ...conn } = t;
    let d;
    try { d = connectors.docker.client(conn); await d.ping(); } catch { throw new DeployError('DOCKER_UNREACHABLE', 502); }
    step('prerequisites', 10);
    const all = await d.listContainers({ all: true }).catch(() => []);
    if (all.some((c) => (c.Names ?? []).includes(`/${spec.container}`))) throw new DeployError('ALREADY_DEPLOYED', 409);
    const used = new Set(all.flatMap((c) => (c.Ports ?? []).map((p) => p.PublicPort).filter(Boolean)));
    if (spec.ports.some((p) => used.has(p.host))) throw new DeployError('PORT_IN_USE', 409);
    step('pull', 30);
    try { jlog.add(`pull ${spec.image}\n`); await d.pullImage(spec.image, { onProgress: () => {} }); } catch { throw new DeployError('IMAGE_PULL_FAILED', 502); }
    step('install', 60);
    internal.cleanup = { kind: 'docker', instanceId: target.instanceId, container: spec.container, volumes: spec.volumes.map((v) => v.name) };
    try {
      const { id } = await d.createContainer({
        name: spec.container, Image: spec.image, Env: spec.env, ...(spec.command.length ? { Cmd: spec.command } : {}), Labels: { 'ologicos.deploy': 'true' },
        ExposedPorts: Object.fromEntries(spec.ports.map((p) => [`${p.container}/${p.protocol}`, {}])),
        HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Binds: spec.volumes.map((v) => `${v.name}:${v.path}`),
          PortBindings: Object.fromEntries(spec.ports.map((p) => [`${p.container}/${p.protocol}`, [{ HostPort: String(p.host) }]])) },
      });
      await d.start(id);
      jlog.add(`conteneur ${spec.container} démarré\n`);
      return { d, id };
    } catch (e) { jlog.add(`erreur : ${String(e?.code ?? 'ERROR')} ${String(e?.message ?? '').slice(0, 160)}\n`); throw new DeployError('INSTALL_FAILED', 502); }
  }

  async function sshRunner(target) {
    let ssh;
    // `target.conn` : machine tout juste créée (LXC), absente de la fédération.
    try { ssh = target.conn ? { ...target.conn, osType: 'linux' } : await sshFederation.resolve(target.instanceId); } catch { throw new DeployError('NOT_FOUND', 404); }
    const { config: _c, sourceModule: _m, sourceInstanceId: _i, name: _n, osType, ...conn } = ssh;
    if (osType !== 'linux') throw new DeployError('UNSUPPORTED_TARGET', 400);
    const run = async (cmd, opts) => {
      try { return await connectors.ssh.exec(conn, cmd, opts); } catch (e) { throw new DeployError(e?.code === 'AUTH' ? 'SSH_AUTH' : 'SSH_UNREACHABLE', 502); }
    };
    run.conn = conn; // identifiants de la cible : exposés aux gabarits `{{ssh.*}}` uniquement, jamais journalisés
    return run;
  }

  async function deploySsh({ target, spec, step, jlog, internal }) {
    const run = await sshRunner(target);
    step('prerequisites', 10);
    const check = `command -v docker >/dev/null 2>&1 || exit 13; if docker info >/dev/null 2>&1; then D=docker; elif [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; then D="sudo -n docker"; else exit 14; fi; $D ps -a --format '{{.Names}}' | grep -qx ${shq(spec.container)} && exit 15; exit 0`;
    const pre = await run(`sh -c ${shq(check)}`, { timeoutMs: 30_000 });
    jlog.add(`[prérequis exit ${pre.code}]\n`);
    if (pre.code === 13) throw new DeployError('DOCKER_MISSING', 409);
    if (pre.code === 14) throw new DeployError('SUDO_REQUIRED', 409);
    if (pre.code === 15) throw new DeployError('ALREADY_DEPLOYED', 409);
    if (pre.code !== 0) throw new DeployError('PREREQUISITES_FAILED', 409);
    step('install', 40);
    internal.cleanup = { kind: 'ssh', instanceId: target.instanceId, container: spec.container, volumes: spec.volumes.map((v) => v.name) };
    const script = dockerRunScript(spec);
    jlog.add(`$ docker run ${spec.container} (${spec.image})\n`);
    const r = await run('bash -s', { timeoutMs: installTimeoutMs, stdin: script, maxBytes: 64 * 1024, onData: (t) => jlog.add(t) });
    jlog.flush(); jlog.add(`[exit ${r.code}]\n`);
    if (r.code !== 0) throw new DeployError('INSTALL_FAILED', 502);
    return {};
  }


  /** Installation native (apt/dnf ou script officiel) puis services systemd et commandes `setup` (root, valeurs citées pour le shell). */
  async function deployNative({ target, recipe, vars, values, host, step, jlog }) {
    const n = recipe.native;
    const run = await sshRunner(target);
    step('prerequisites', 10);
    const portKey = n.ready?.portKey;
    const checks = [
      '[ "$(uname -s)" = Linux ] || exit 11',
      '[ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null || exit 14',
      n.script ? 'command -v curl >/dev/null 2>&1 || exit 12' : '',
      n.services?.length ? 'command -v systemctl >/dev/null 2>&1 || exit 17' : '',
      `if command -v apt-get >/dev/null 2>&1; then F=apt; elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then F=dnf; else F=none; fi`,
      n.script ? '' : `case "$F" in ${n.apt ? 'apt) ;;' : ''} ${n.dnf ? 'dnf) ;;' : ''} *) exit 16;; esac`,
      ...[].concat(n.detect ?? []).map((c) => `command -v ${shq(c)} >/dev/null 2>&1 && exit 15`),
      portKey && Number.isInteger(Number(values[portKey])) ? `if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -Eq ':${Number(values[portKey])}[[:space:]]'; then exit 18; fi` : '',
      'exit 0',
    ].filter(Boolean).join('; ');
    const pre = await run(`sh -c ${shq(checks)}`, { timeoutMs: 30_000 });
    jlog.add(`[prérequis exit ${pre.code}]\n`);
    const refusals = { 11: 'UNSUPPORTED_TARGET', 12: 'CURL_MISSING', 14: 'SUDO_REQUIRED', 15: 'ALREADY_DEPLOYED', 16: 'PACKAGE_MANAGER_UNSUPPORTED', 17: 'SYSTEMD_REQUIRED', 18: 'PORT_IN_USE' };
    if (pre.code !== 0) throw new DeployError(refusals[pre.code] ?? 'PREREQUISITES_FAILED', 409);
    step('install', 35);
    const script = nativeScript(n, vars);
    jlog.add(`$ installation native (${n.script ? 'script' : 'paquets'}) sur ${host}\n`);
    const r = await run('bash -s', { timeoutMs: installTimeoutMs, stdin: script, maxBytes: 64 * 1024, onData: (t) => jlog.add(t) });
    jlog.flush(); jlog.add(`[exit ${r.code}]\n`);
    if (r.code !== 0) throw new DeployError('INSTALL_FAILED', 502);
  }

  /** Identifiants SSH de la cible pour `{{ssh.*}}` (instance créée sur la même machine). */
  async function sshVars(target) {
    const run = await sshRunner(target);
    const c = run.conn;
    return { host: c.host, port: c.port, username: c.username, password: c.password ?? '', privateKey: c.privateKey ?? '', passphrase: c.passphrase ?? '', hostKeySha256: c.hostKeySha256 ?? '', authType: c.privateKey ? 'privateKey' : 'password' };
  }


  /** Étapes `postDeploy` (HTTP d'initialisation, attente de port) : depuis le maître, sans jamais journaliser corps ni réponse. */
  async function runPostDeploy({ recipe, vars, values, host, step, jlog }) {
    const steps = recipe.postDeploy ?? [];
    for (const [i, st] of steps.entries()) {
      const port = Number(values[st.portKey]);
      if (!Number.isInteger(port)) throw new DeployError('RECIPE_INVALID', 500);
      step('configure', 86 + i);
      if (st.type === 'wait') {
        const deadline = Date.now() + (st.timeoutSec ?? 60) * 1000;
        while (!(await probe(host, port))) { if (Date.now() > deadline) throw new DeployError('POST_DEPLOY_FAILED', 504); await sleep(2000); }
        jlog.add(`port ${port} joignable\n`);
        continue;
      }
      const method = st.method ?? 'POST'; const expect = st.expect ?? [200];
      const json = st.json ? renderDeep(st.json, vars) : undefined;
      let status = null;
      for (let attempt = 0; attempt <= (st.retries ?? 0); attempt++) {
        try { status = (await connectors.rest.request({ url: `http://${host}:${port}${st.path}`, method, ...(json ? { json } : {}), timeoutMs: (st.timeoutSec ?? 15) * 1000 })).status; } catch { status = null; }
        if (expect.includes(status)) break;
        if (attempt < (st.retries ?? 0)) await sleep(2000);
      }
      jlog.add(`${method} ${st.path} → ${status ?? 'injoignable'}\n`);
      if (!expect.includes(status)) throw new DeployError('POST_DEPLOY_FAILED', 502);
    }
  }

  /** Configuration de l'instance (ou aperçu des valeurs utiles : adresse, identifiant). */
  const instanceMapOf = (recipe, method) => ({ ...recipe.instanceMap, ...(recipe[method]?.instanceMap ?? {}) });
  const isSafe = (tpl) => typeof tpl === 'string' && !/\{\{\s*(secret|ssh)\./.test(tpl);

  /** Adresse d'accès affichée à la fin : jamais un gabarit qui contient un secret. */
  function accessOf({ recipe, method, vars, host, values }) {
    const tpl = [recipe.url, instanceMapOf(recipe, method).baseUrl].find(isSafe);
    if (tpl) return String(render(tpl, vars));
    const portKey = recipe[method].ready?.portKey ?? recipe.docker?.ports?.[0]?.key;
    return portKey && values[portKey] ? `${host}:${values[portKey]}` : host;
  }

  /** Sans instance, un secret généré serait perdu : une entrée privée du coffre de l'appelant par secret. */
  async function storeSecrets({ recipe, method, vars, name, user, rec, internal }) {
    const tpl = [recipe.username, instanceMapOf(recipe, method).username].find(isSafe);
    const username = String(tpl ? render(tpl, vars) : 'admin') || 'admin';
    for (const g of recipe.generated ?? []) {
      const label = `${name} — ${rec.appId} (${g.key})`.slice(0, 80);
      let entry;
      try { entry = await vault.create(user, { type: 'username_password', label, secretPayload: { username, password: vars.secret[g.key] } }); }
      catch { throw new DeployError('VAULT_UNAVAILABLE', 500); }
      internal.vaultIds.push(entry.id);
      rec.vault.push({ id: entry.id, label });
    }
  }

  /**
   * Lance un déploiement : validations synchrones (400/404/409), puis exécution en tâche de fond.
   * Sans `recipe`, celle du module `moduleId`. `appId` nomme conteneurs et stacks (défaut : le module). `createInstance` n'a
   * d'effet que si le module lié est chargé et que la recette porte un `instanceMap` : son absence n'empêche jamais de déployer.
   */
  async function start({ moduleId = null, recipe = moduleRecipe(moduleId), recipeId = null, appId = moduleId, name, target, params, method, user = null, visibility, tags, lxc: lxcInput, createInstance }) {
    if (typeof appId !== 'string' || !APP_ID.test(appId)) throw new DeployError('RECIPE_INVALID', 500);
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new DeployError('INVALID_NAME', 400);
    if (!target || !BY_KIND[target.kind] || typeof target.instanceId !== 'string') throw new DeployError('INVALID_TARGET', 400);
    const known = (await targets({ user })).find((t) => t.kind === target.kind && t.instanceId === target.instanceId);
    if (!known) throw new DeployError('NOT_FOUND', 404);
    // Méthode : la première que la recette offre pour ce type de cible, sauf choix explicite.
    const isLxc = target.kind === 'lxc';
    const chosen = method ?? BY_KIND[target.kind].find((m) => recipe[m]);
    if (!METHODS.includes(chosen) || !recipe[chosen]) throw new DeployError('INVALID_METHOD', 400);
    if (!BY_KIND[target.kind].includes(chosen)) throw new DeployError('UNSUPPORTED_TARGET', 400);
    if (usesSsh(recipe, chosen) && target.kind !== 'ssh' && !isLxc) throw new DeployError('UNSUPPORTED_TARGET', 400);
    const { values, errors } = resolveParams(recipe, params);
    if (errors.length) throw Object.assign(new DeployError('INVALID_PARAMS', 400), { details: errors });
    const manageable = !!moduleId && registry.get(moduleId)?.status === 'loaded' && Object.keys(instanceMapOf(recipe, chosen)).length > 0;
    const allowed = manageable && (!user || canAccessModule(user, moduleId));
    if (manageable && createInstance === true && !allowed) throw new DeployError('MODULE_FORBIDDEN', 403);
    const managed = allowed && createInstance !== false;
    if (!managed && recipe.generated?.length && (!vault || !user)) throw new DeployError('VAULT_UNAVAILABLE', 409);
    if (managed && (await instances.list({ moduleId })).some((i) => i.name === name.trim())) throw new DeployError('NAME_TAKEN', 409);
    const key = `${target.kind}:${target.instanceId}:${appId}`;
    if (running.has(key)) throw new DeployError('DEPLOY_IN_PROGRESS', 409);
    running.add(key);
    let spec = null;
    try { if (isLxc) spec = await lxc.prepare({ recipe, input: lxcInput, user, name: name.trim(), managed }); } catch (e) { running.delete(key); throw e; }

    const secrets = Object.fromEntries((recipe.generated ?? []).map((g) => [g.key, generate(g.kind, g.length)]));
    let host = known.host || '127.0.0.1';
    const vars = { param: values, secret: secrets, host, name: name.trim(), ssh: {} };
    const id = randomUUID();
    const internal = { cleanup: null, vaultIds: [], userId: user ? String(user._id ?? user.id) : null };
    const jlog = createDeployLog({ secrets: () => [...Object.values(secrets), vars.ssh.password, vars.ssh.privateKey, vars.ssh.passphrase, spec?.password, internal.generatedKey].filter(Boolean) });
    const rec = { id, appId, recipeId, moduleId, method: chosen, managed, access: null, vault: [], warning: null, name: name.trim(), kind: target.kind, target: known.name, status: 'running', step: 'start', percent: 0, code: null, instanceId: null, cleanable: false, at: clock(), jlog };
    runs.set(id, { rec, internal });
    while (runs.size > MAX_KEPT) runs.delete(runs.keys().next().value);
    const state = (step, percent, status = 'running', code = null) => {
      Object.assign(rec, { step, percent, status, code, at: clock(), cleanable: status === 'failed' && !!internal.cleanup });
      emitProgress({ deploymentId: id, userId: internal.userId, appId, moduleId, name: rec.name, step, status, percent, code });
    };
    const step = (s, p) => state(s, p);

    (async () => {
      try {
        state('start', 5);
        // LXC : la machine est créée ici, puis traitée comme une cible SSH ordinaire. Son nettoyage (détruire le LXC)
        // prime sur celui du conteneur, d'où l'objet `internal` distinct passé à l'installation.
        let machine = target; let installStep = step; let installState = internal;
        if (isLxc) {
          machine = await lxc.provision({ target, spec, method: chosen, user, name: rec.name, step, jlog, internal });
          host = machine.conn.host; vars.host = host;
          installStep = (s, p) => step(s, Math.max(p, rec.percent)); installState = {};
        }
        if (usesSsh(recipe, chosen)) vars.ssh = await sshVars(machine);
        if (chosen === 'windows') {
          const { reboot } = await windows.deploy({ target, recipe, vars, values, name: rec.name, step: installStep, jlog });
          if (reboot) rec.warning = 'REBOOT_REQUIRED';
        } else if (chosen === 'native') await deployNative({ target: machine, recipe, vars, values, host, step: installStep, jlog });
        else if (chosen === 'compose') {
          const ctx = { target: machine, recipe, stack: `ologicos-${appId}-${slug(rec.name) || 'inst'}`.slice(0, 63).replace(/-+$/, ''), vars, step: installStep, jlog, internal: installState, userId: internal.userId };
          if (target.kind === 'docker') await compose.deployDocker(ctx); else await compose.deploySsh({ ...ctx, run: await sshRunner(machine), timeoutMs: installTimeoutMs });
        } else {
          const container = containerSpec({ recipe, appId, name: rec.name, vars, params: values });
          const ctx = { target: machine, spec: container, step: installStep, jlog, internal: installState };
          if (target.kind === 'docker') await deployDocker(ctx); else await deploySsh(ctx);
        }
        rec.access = accessOf({ recipe, method: chosen, vars, host, values });
        // Dès l'installation : si la suite échoue, l'application installée garde un mot de passe connu.
        if (!managed) await storeSecrets({ recipe, method: chosen, vars, name: rec.name, user, rec, internal });
        const ready = recipe[chosen].ready ?? { type: 'tcp' };
        const portKey = ready.portKey ?? recipe.docker?.ports?.[0]?.key;
        if (ready.type !== 'none' && portKey) {
          step('wait', 80);
          const port = Number(values[portKey]);
          const deadline = Date.now() + (ready.timeoutSec ? ready.timeoutSec * 1000 : defaultReadyMs);
          while (!(await probe(host, port))) {
            if (Date.now() > deadline) throw new DeployError('READY_TIMEOUT', 504);
            await sleep(2000);
          }
          jlog.add(`service joignable sur ${host}:${port}\n`);
        }
        if (recipe.postDeploy?.length) await runPostDeploy({ recipe, vars, values, host, step, jlog });
        if (managed) {
          step('create-instance', 92);
          const config = Object.fromEntries(Object.entries(instanceMapOf(recipe, chosen)).map(([k, v]) => [k, render(v, vars)]));
          let inst;
          try { inst = await instances.create(moduleId, { name: rec.name, config, ...(visibility ? { visibility } : {}), ...(tags ? { tags } : {}) }, user, { draft: recipe.draft === true }); }
          catch (e) { throw new DeployError(e?.statusCode === 402 ? 'LICENSE_LIMIT' : 'INSTANCE_CREATE_FAILED', e?.statusCode === 402 ? 402 : 500); }
          rec.instanceId = String(inst.id ?? inst._id);
        }
        // Consigne finale. Celle d'une recette `draft` parle de l'instance à compléter : sans objet si aucune n'est créée.
        if (recipe.manual && (managed || !recipe.draft)) rec.manual = recipe.manual;
        internal.cleanup = null; // déploiement adopté : plus de nettoyage proposé
        state('done', 100, 'completed');
      } catch (e) {
        const code = e instanceof DeployError ? e.code : 'DEPLOY_FAILED';
        log.warn?.({ deploymentId: id, appId, moduleId, code }, 'Déploiement d\'application échoué');
        state('failed', 0, 'failed', code);
      } finally {
        jlog.flush(); running.delete(key);
        for (const fn of finished) { try { await fn({ ...publicView(rec), userId: internal.userId }); } catch (e) { log.warn?.({ err: e.message }, 'Historique de déploiement non enregistré'); } }
      }
    })();
    return { deploymentId: id };
  }

  /** Suivi : propriétaire du déploiement ou administrateur ; sinon introuvable. */
  function get(id, { user = null } = {}) {
    const r = runs.get(String(id));
    if (!r || (user && user.role !== 'admin' && r.internal.userId !== String(user._id ?? user.id))) return null;
    return publicView(r.rec);
  }
  const list = ({ user = null } = {}) => [...runs.values()].filter((r) => !user || user.role === 'admin' || r.internal.userId === String(user._id ?? user.id)).map((r) => publicView(r.rec));

  /** Nettoyage explicite d'un déploiement échoué : supprime conteneur et volumes créés (jamais automatique). */
  async function cleanup(id, { user = null } = {}) {
    const r = runs.get(String(id));
    if (!r || !get(id, { user })) throw new DeployError('NOT_FOUND', 404);
    const c = r.internal.cleanup;
    if (r.rec.status !== 'failed' || !c) throw new DeployError('NOTHING_TO_CLEAN', 409);
    if (c.kind === 'lxc') await lxc.cleanup(c, { user });
    else if (c.kind === 'compose-docker') await compose.cleanupDocker(c, { userId: r.internal.userId });
    else if (c.kind === 'docker') {
      let t; try { t = await dockerFederation.resolve(c.instanceId); } catch { throw new DeployError('NOT_FOUND', 404); }
      const { name: _n, ...conn } = t;
      const d = connectors.docker.client(conn);
      try {
        await d.remove(c.container, { force: true, removeVolumes: false }).catch(() => {});
        for (const v of c.volumes) await d.removeVolume(v, { force: true }).catch(() => {});
      } catch { throw new DeployError('CLEANUP_FAILED', 502); }
    } else {
      const run = await sshRunner({ instanceId: c.instanceId });
      const script = c.kind === 'compose-ssh' ? compose.cleanupScript(c) : `if docker info >/dev/null 2>&1; then D=docker; else D="sudo -n docker"; fi\n$D rm -f ${shq(c.container)} >/dev/null 2>&1 || true\n${c.volumes.map((v) => `$D volume rm -f ${shq(v)} >/dev/null 2>&1 || true`).join('\n')}\n`;
      const x = await run('bash -s', { timeoutMs: 60_000, stdin: script });
      if (x.code !== 0) throw new DeployError('CLEANUP_FAILED', 502);
    }
    // Les identifiants d'une application supprimée n'ont plus d'usage.
    if (user && vault) for (const v of r.internal.vaultIds.splice(0)) await vault.remove(user, v).catch(() => {});
    r.rec.vault = [];
    r.internal.cleanup = null; r.rec.cleanable = false; r.rec.jlog.add('[nettoyage effectué]\n');
    return publicView(r.rec);
  }

  /** Valeurs du formulaire « nouveau LXC » pour une cible visible par l'appelant. */
  async function lxcOptions(instanceId, { user = null, node } = {}) {
    if (!(await lxc.targets({ user })).some((t) => t.instanceId === instanceId)) throw new DeployError('NOT_FOUND', 404);
    return lxc.options(instanceId, { node });
  }

  /** Ce que chaque méthode exécuterait, avec des valeurs d'exemple et des secrets remplacés par `<clé>`. */
  function preview(recipe) {
    const vars = sampleVars(recipe, (k) => `<${k}>`);
    const scripts = {
      docker: () => dockerRunScript(containerSpec({ recipe, appId: 'app', name: vars.name, vars, params: vars.param })),
      compose: () => compose.preview(recipe, vars),
      native: () => nativeScript(recipe.native, vars),
      windows: () => installScript(recipe.windows, vars, { name: vars.name, ports: (recipe.windows.openPorts ?? []).map((k) => vars.param[k]) }),
    };
    return Object.fromEntries(methodsOf(recipe).map((m) => [m, scripts[m]()]));
  }

  return {
    preview, targets, start, get, list, cleanup, lxcOptions, validateCompose: compose.validate, composeAvailable: compose.available,
    /** `fn(vue publique + userId)` à la fin de chaque déploiement. */
    onFinished: (fn) => { finished.add(fn); return () => finished.delete(fn); },
    supports: (moduleId) => !!registry.get(moduleId)?.manifest?.deploy,
    methods: (moduleId) => methodsOf(registry.get(moduleId)?.manifest?.deploy),
  };
}
