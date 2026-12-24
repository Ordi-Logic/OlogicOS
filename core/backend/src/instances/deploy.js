/**
 * Déploiement d'une instance de module sur un hôte Docker déclaré ou un hôte Linux (SSH fédéré) : le module déclare une recette
 * (`deploy` dans module.json), le cœur l'exécute, attend que le service réponde, puis crée l'instance (secrets générés chiffrés).
 * Le cœur reste agnostique : aucune connaissance d'un module précis. Codes d'échec génériques ; jamais de secret dans le journal,
 * les événements, l'audit ni la vue publique d'un déploiement.
 */
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { shq, createDeployLog, DeployError } from '../deploy-common.js';
import { canSee } from '../auth/ownership.js';
import { canAccessModule } from '../auth/access.js';
import { createLxcSteps } from './deploy-lxc.js';

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const SAFE_STRING = /^[A-Za-z0-9_.@:/ -]{0,100}$/;
const VAR = /\{\{\s*(param|secret|ssh)\.([A-Za-z][A-Za-z0-9]*)\s*\}\}|\{\{\s*(host|name)\s*\}\}/g;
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

/**
 * Remplace les gabarits ; un gabarit seul garde son type (nombre, booléen). Variable inconnue = recette invalide.
 * `quote` : chaque valeur est citée pour le shell (commandes `setup` d'une installation native).
 */
export function render(tpl, vars, { quote = false } = {}) {
  if (typeof tpl !== 'string') return tpl;
  const lookup = (kind, key, bare) => {
    const v = bare ? vars[bare] : vars[kind]?.[key];
    if (v === undefined || v === null) { if (kind === 'ssh') return ''; throw new DeployError('RECIPE_INVALID', 500); }
    return quote ? shq(String(v)) : v;
  };
  const whole = new RegExp(`^(?:${VAR.source})$`).exec(tpl);
  if (whole) return lookup(whole[1], whole[2], whole[3]);
  return tpl.replace(VAR, (_m, kind, key, bare) => String(lookup(kind, key, bare)));
}

/** Rend récursivement les gabarits d'un objet JSON (corps de requête de `postDeploy`). */
const renderDeep = (v, vars) => (typeof v === 'string' ? render(v, vars) : Array.isArray(v) ? v.map((x) => renderDeep(x, vars)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renderDeep(x, vars)])) : v);

/** La recette (méthode choisie) lit-elle les identifiants SSH de la cible (`{{ssh.*}}`) ? */
const usesSsh = (recipe, method) => JSON.stringify([method === 'native' ? recipe.native : recipe.docker, recipe.instanceMap, recipe.native?.instanceMap]).includes('{{ssh.');

export function createInstanceDeployer({
  registry, instances, sshFederation, dockerFederation, connectors, bus = { emit() {} }, emitProgress = () => {}, log = console,
  clock = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), probe = tcpProbe, generate = generateSecret,
  installTimeoutMs = 600_000, defaultReadyMs = 90_000, vault = null, license = null, sshWaitMs = 180_000,
}) {
  const running = new Set(); // une opération par cible + module
  const runs = new Map(); // id → { view, internal }
  const recipeOf = (moduleId) => {
    const e = registry.get(moduleId);
    if (!e || e.status !== 'loaded' || !e.manifest?.deploy) throw new DeployError('DEPLOY_UNSUPPORTED', 400);
    return { recipe: e.manifest.deploy, manifest: e.manifest };
  };

  const lxc = createLxcSteps({ registry, instances, connectors, vault, license, sleep, sshWaitMs, installTimeoutMs });

  /** Cibles visibles par l'appelant (`user === null` : système, non filtré). Sans secret. */
  async function targets({ user = null, moduleId = null } = {}) {
    const onlyNative = moduleId && registry.get(moduleId)?.manifest?.deploy && !registry.get(moduleId).manifest.deploy.docker;
    const keep = async (t) => { if (!user) return true; const i = await instances.get(t.sourceInstanceId).catch(() => null); return !!i && canAccessModule(user, i.moduleId) && canSee(user, i); };
    const out = [];
    for (const t of (await sshFederation.list({})).filter((x) => x.osType === 'linux')) if (await keep(t)) out.push({ kind: 'ssh', instanceId: t.sourceInstanceId, name: t.name, host: t.host, module: t.sourceModule });
    for (const t of onlyNative ? [] : await dockerFederation.list()) if (await keep(t)) out.push({ kind: 'docker', instanceId: t.sourceInstanceId, name: t.name, host: t.host, module: t.sourceModule });
    out.push(...await lxc.targets({ user }));
    return out;
  }

  const publicView = (r) => ({ id: r.id, moduleId: r.moduleId, name: r.name, kind: r.kind, target: r.target, status: r.status, step: r.step, percent: r.percent, code: r.code, instanceId: r.instanceId, cleanable: r.cleanable, manual: r.manual ?? null, at: r.at, log: r.jlog.snapshot() });

  /** Spécification de conteneur commune (Docker API et ligne `docker run`). */
  function containerSpec({ recipe, moduleId, name, vars, params }) {
    const d = recipe.docker;
    const env = Object.entries(d.env ?? {}).map(([k, v]) => `${k}=${render(v, vars)}`);
    const ports = (d.ports ?? []).map((p) => ({ container: p.container, protocol: p.protocol ?? 'tcp', host: Number(params[p.key]) }));
    const volumes = (d.volumes ?? []).map((v) => ({ name: `ologicos-${moduleId}-${slug(name)}-${v.name}`.slice(0, 120), path: v.path }));
    const command = (d.command ?? []).map((c) => String(render(c, vars)));
    return { image: `${d.image}:${render(d.tag, vars)}`, env, ports, volumes, command, container: `ologicos-${moduleId}-${slug(name) || 'inst'}`.slice(0, 63) };
  }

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
    const args = [
      '-d', '--name', spec.container, '--restart', 'unless-stopped', '--label', 'ologicos.deploy=true',
      ...spec.ports.flatMap((p) => ['-p', `${p.host}:${p.container}/${p.protocol}`]),
      ...spec.volumes.flatMap((v) => ['-v', `${v.name}:${v.path}`]),
      ...spec.env.flatMap((e) => ['-e', e]),
      spec.image, ...spec.command,
    ].map(shq).join(' ');
    // Script sur stdin : ni variables d'environnement ni mots de passe dans la ligne de commande de la session SSH.
    const script = `set -e\nif docker info >/dev/null 2>&1; then D=docker; else D="sudo -n docker"; fi\n$D pull ${shq(spec.image)}\n$D run ${args}\n`;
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
    const script = `set -e\nif [ "$(id -u)" = 0 ]; then S=; else S="sudo -n"; fi\nif command -v apt-get >/dev/null 2>&1; then F=apt; else F=dnf; fi\n${install.join('\n')}\n${setup.length ? 'echo "[configuration]"\n' : ''}${setup.join('\n')}\n`;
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

  /** Lance un déploiement : validations synchrones (400/404/409), puis exécution en tâche de fond. */
  async function start({ moduleId, name, target, params, method, user = null, visibility, tags, lxc: lxcInput }) {
    const { recipe } = recipeOf(moduleId);
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new DeployError('INVALID_NAME', 400);
    if (!target || !['ssh', 'docker', 'lxc'].includes(target.kind) || typeof target.instanceId !== 'string') throw new DeployError('INVALID_TARGET', 400);
    const known = (await targets({ user })).find((t) => t.kind === target.kind && t.instanceId === target.instanceId);
    if (!known) throw new DeployError('NOT_FOUND', 404);
    // Méthode : Docker (conteneur) ou native (paquets/script) ; par défaut Docker quand la recette le permet.
    // Dans un LXC neuf : natif quand la recette l'offre, sinon Docker (installé dans le LXC).
    const isLxc = target.kind === 'lxc';
    const chosen = method ?? (isLxc ? (recipe.native ? 'native' : 'docker') : target.kind === 'docker' || recipe.docker ? 'docker' : 'native');
    if (!['docker', 'native'].includes(chosen) || !recipe[chosen]) throw new DeployError('INVALID_METHOD', 400);
    if (chosen === 'native' && target.kind !== 'ssh' && !isLxc) throw new DeployError('UNSUPPORTED_TARGET', 400);
    if (usesSsh(recipe, chosen) && target.kind !== 'ssh' && !isLxc) throw new DeployError('UNSUPPORTED_TARGET', 400);
    const { values, errors } = resolveParams(recipe, params);
    if (errors.length) throw Object.assign(new DeployError('INVALID_PARAMS', 400), { details: errors });
    if ((await instances.list({ moduleId })).some((i) => i.name === name.trim())) throw new DeployError('NAME_TAKEN', 409);
    const spec = isLxc ? await lxc.prepare({ recipe, input: lxcInput, user, name: name.trim() }) : null;
    const key = `${target.kind}:${target.instanceId}:${moduleId}`;
    if (running.has(key)) throw new DeployError('DEPLOY_IN_PROGRESS', 409);
    running.add(key);

    const secrets = Object.fromEntries((recipe.generated ?? []).map((g) => [g.key, generate(g.kind, g.length)]));
    let host = known.host || '127.0.0.1';
    const vars = { param: values, secret: secrets, host, name: name.trim(), ssh: {} };
    const id = randomUUID();
    const jlog = createDeployLog({ secrets: () => [...Object.values(secrets), vars.ssh.password, vars.ssh.privateKey, vars.ssh.passphrase, spec?.password, internal.generatedKey].filter(Boolean) });
    const internal = { cleanup: null, userId: user ? String(user._id ?? user.id) : null };
    const rec = { id, moduleId, name: name.trim(), kind: target.kind, target: known.name, status: 'running', step: 'start', percent: 0, code: null, instanceId: null, cleanable: false, at: clock(), jlog };
    runs.set(id, { rec, internal });
    while (runs.size > MAX_KEPT) runs.delete(runs.keys().next().value);
    const state = (step, percent, status = 'running', code = null) => {
      Object.assign(rec, { step, percent, status, code, at: clock(), cleanable: status === 'failed' && !!internal.cleanup });
      emitProgress({ deploymentId: id, userId: internal.userId, moduleId, name: rec.name, step, status, percent, code });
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
        if (chosen === 'native') await deployNative({ target: machine, recipe, vars, values, host, step: installStep, jlog });
        else {
          const container = containerSpec({ recipe, moduleId, name: rec.name, vars, params: values });
          const ctx = { target: machine, spec: container, step: installStep, jlog, internal: installState };
          if (target.kind === 'docker') await deployDocker(ctx); else await deploySsh(ctx);
        }
        const ready = (chosen === 'native' ? recipe.native.ready : recipe.docker.ready) ?? { type: 'tcp' };
        if (ready.type !== 'none') {
          step('wait', 80);
          const portKey = ready.portKey ?? recipe.docker?.ports?.[0]?.key;
          const port = Number(values[portKey]);
          const deadline = Date.now() + (ready.timeoutSec ? ready.timeoutSec * 1000 : defaultReadyMs);
          while (!(await probe(host, port))) {
            if (Date.now() > deadline) throw new DeployError('READY_TIMEOUT', 504);
            await sleep(2000);
          }
          jlog.add(`service joignable sur ${host}:${port}\n`);
        }
        if (recipe.postDeploy?.length) await runPostDeploy({ recipe, vars, values, host, step, jlog });
        step('create-instance', 92);
        const config = Object.fromEntries(Object.entries({ ...recipe.instanceMap, ...(chosen === 'native' ? recipe.native.instanceMap : {}) }).map(([k, v]) => [k, render(v, vars)]));
        let inst;
        try { inst = await instances.create(moduleId, { name: rec.name, config, ...(visibility ? { visibility } : {}), ...(tags ? { tags } : {}) }, user, { draft: recipe.draft === true }); }
        catch (e) { throw new DeployError(e?.statusCode === 402 ? 'LICENSE_LIMIT' : 'INSTANCE_CREATE_FAILED', e?.statusCode === 402 ? 402 : 500); }
        rec.instanceId = String(inst.id ?? inst._id);
        if (recipe.draft && recipe.manual) rec.manual = recipe.manual; // étape humaine restante (secret à saisir)
        internal.cleanup = null; // conteneur adopté par l'instance : plus de nettoyage proposé
        state('done', 100, 'completed');
        bus.emit({ type: 'core.instance.deployed', severity: 'info', payload: { moduleId, instanceId: rec.instanceId, name: rec.name, kind: target.kind } });
      } catch (e) {
        const code = e instanceof DeployError ? e.code : 'DEPLOY_FAILED';
        log.warn?.({ deploymentId: id, moduleId, code }, 'Déploiement d\'instance échoué');
        state('failed', 0, 'failed', code);
        bus.emit({ type: 'core.instance.deploy_failed', severity: 'warning', payload: { moduleId, name: rec.name, code } });
      } finally { jlog.flush(); running.delete(key); }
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
      const script = `if docker info >/dev/null 2>&1; then D=docker; else D="sudo -n docker"; fi\n$D rm -f ${shq(c.container)} >/dev/null 2>&1 || true\n${c.volumes.map((v) => `$D volume rm -f ${shq(v)} >/dev/null 2>&1 || true`).join('\n')}\n`;
      const x = await run('bash -s', { timeoutMs: 60_000, stdin: script });
      if (x.code !== 0) throw new DeployError('CLEANUP_FAILED', 502);
    }
    r.internal.cleanup = null; r.rec.cleanable = false; r.rec.jlog.add('[nettoyage effectué]\n');
    return publicView(r.rec);
  }

  /** Valeurs du formulaire « nouveau LXC » pour une cible visible par l'appelant. */
  async function lxcOptions(instanceId, { user = null, node } = {}) {
    if (!(await lxc.targets({ user })).some((t) => t.instanceId === instanceId)) throw new DeployError('NOT_FOUND', 404);
    return lxc.options(instanceId, { node });
  }

  return { targets, start, get, list, cleanup, lxcOptions, supports: (moduleId) => !!registry.get(moduleId)?.manifest?.deploy,
    methods: (moduleId) => ['docker', 'native'].filter((m) => registry.get(moduleId)?.manifest?.deploy?.[m]) };
}
