/**
 * Stacks Compose du déploiement d'applications. L'interprétation appartient au module qui déclare `federation.composeDeploy` :
 * sur un hôte Docker il déploie lui-même (politique de l'instance) ; sur Linux/SSH il rend un fichier normalisé, seul exécuté
 * sur la machine. Une option Compose non prise en charge ne peut donc jamais y passer inaperçue.
 */
import { shq, DeployError } from '../deploy-common.js';
import { render, sampleVars } from './deploy-render.js';

export const STACK_ROOT = '/opt/ologicos';
/** Codes du module Compose → codes génériques. */
const CODES = {
  CONFLICT: 'ALREADY_DEPLOYED', port_conflict: 'PORT_IN_USE', bind_mount_forbidden: 'MOUNT_FORBIDDEN', host_network_forbidden: 'MOUNT_FORBIDDEN',
  AUTH: 'DOCKER_UNREACHABLE', CONNECT: 'DOCKER_UNREACHABLE', invalid_auth: 'DOCKER_UNREACHABLE', invalid_target: 'DOCKER_UNREACHABLE', UNREACHABLE: 'DOCKER_UNREACHABLE', TIMEOUT: 'DOCKER_UNREACHABLE', ECONNREFUSED: 'DOCKER_UNREACHABLE', NOT_FOUND: 'IMAGE_PULL_FAILED',
};
const INVALID = /^(invalid_|yaml_syntax|missing_|unsupported_feature|capability_forbidden)/;
const codeOf = (e) => CODES[e?.code] ?? (INVALID.test(e?.code ?? '') ? 'COMPOSE_INVALID' : 'INSTALL_FAILED');

export function createComposeSteps({ registry, instances }) {
  const providers = () => [...registry.values()].filter((e) => e.status === 'loaded' && e.manifest?.federation?.composeDeploy && e.handlers?.composeDeployer);
  const any = () => { const p = providers()[0]?.handlers.composeDeployer; if (!p) throw new DeployError('COMPOSE_UNAVAILABLE', 409); return p; };
  const of = async (instanceId) => {
    const inst = await instances.get(instanceId).catch(() => null);
    const p = inst && providers().find((e) => e.moduleId === inst.moduleId)?.handlers.composeDeployer;
    if (!p) throw new DeployError('COMPOSE_UNAVAILABLE', 409);
    return p;
  };
  const envOf = (recipe, vars) => Object.entries(recipe.compose.env ?? {}).map(([key, tpl]) => ({ key, value: String(render(tpl, vars)), isSecret: /\{\{\s*secret\./.test(tpl) }));

  const socketOk = (recipe) => recipe.compose.requiresDockerSocket === true;
  /** Vérification hors exécution (éditeur), avec des valeurs d'exemple : tableau de { code, detail }. */
  function validate(recipe) {
    let env;
    try { env = envOf(recipe, sampleVars(recipe)); } catch { return [{ code: 'missing_variable', detail: null }]; }
    return any().validate({ yaml: recipe.compose.yaml, env, allowSocket: socketOk(recipe) });
  }
  const preview = (recipe, vars) => any().render({ stackName: 'exemple', yaml: recipe.compose.yaml, env: envOf(recipe, vars), allowSocket: socketOk(recipe) }).content;

  async function deployDocker({ target, recipe, stack, vars, step, jlog, internal, userId }) {
    const provider = await of(target.instanceId);
    step('install', 40);
    try {
      const r = await provider.deploy(target.instanceId, {
        stackName: stack, yaml: recipe.compose.yaml, env: envOf(recipe, vars), userId, log: (t) => jlog.add(`${t}\n`),
        onStarted: () => { internal.cleanup = { kind: 'compose-docker', instanceId: target.instanceId, stack }; },
      });
      if (!r.ok) throw Object.assign(new Error('not_running'), { code: 'not_running' });
    } catch (e) {
      jlog.add(`stack ${stack} : ${String(e?.code ?? 'ERROR')}${typeof e?.detail === 'string' ? ` (${e.detail})` : ''}\n`);
      throw new DeployError(codeOf(e), 502);
    }
  }

  async function deploySsh({ run, target, recipe, stack, vars, step, jlog, internal, timeoutMs }) {
    let file;
    try { file = any().render({ stackName: stack, yaml: recipe.compose.yaml, env: envOf(recipe, vars), allowSocket: socketOk(recipe) }); }
    catch (e) { if (e instanceof DeployError) throw e; jlog.add(`stack ${stack} : ${String(e?.code ?? 'ERROR')}\n`); throw new DeployError(codeOf(e), 409); }
    const dir = `${STACK_ROOT}/${stack}`;
    step('prerequisites', 10);
    const checks = [
      '[ "$(uname -s)" = Linux ] || exit 11',
      'if [ "$(id -u)" = 0 ]; then S=; elif sudo -n true 2>/dev/null; then S="sudo -n"; else exit 14; fi',
      'command -v docker >/dev/null 2>&1 || exit 13', '$S docker compose version >/dev/null 2>&1 || exit 19',
      `[ ! -e ${shq(dir)} ] || exit 15`, `[ -z "$($S docker ps -aq --filter ${shq(`label=com.docker.compose.project=${stack}`)})" ] || exit 15`,
      ...file.ports.map((p) => `if command -v ss >/dev/null 2>&1 && ss -${p.protocol === 'udp' ? 'lun' : 'ltn'} 2>/dev/null | grep -Eq ':${Number(p.hostPort)}[[:space:]]'; then exit 18; fi`),
      'exit 0',
    ].join('; ');
    const pre = await run(`sh -c ${shq(checks)}`, { timeoutMs: 30_000 });
    jlog.add(`[prérequis exit ${pre.code}]\n`);
    const refusals = { 11: 'UNSUPPORTED_TARGET', 13: 'DOCKER_MISSING', 14: 'SUDO_REQUIRED', 15: 'ALREADY_DEPLOYED', 18: 'PORT_IN_USE', 19: 'COMPOSE_MISSING' };
    if (pre.code !== 0) throw new DeployError(refusals[pre.code] ?? 'PREREQUISITES_FAILED', 409);
    step('install', 40);
    internal.cleanup = { kind: 'compose-ssh', instanceId: target.instanceId, stack };
    // Fichier normalisé transmis sur stdin (il contient les secrets) et lisible par root seulement.
    const script = `set -e
umask 077
if [ "$(id -u)" = 0 ]; then S=; else S="sudo -n"; fi
$S mkdir -p ${shq(dir)}
base64 -d <<'OLOGICOS_EOF' | $S tee ${shq(`${dir}/compose.json`)} >/dev/null
${Buffer.from(file.content).toString('base64').replace(/.{1,76}/g, '$&\n').trimEnd()}
OLOGICOS_EOF
$S chmod 600 ${shq(`${dir}/compose.json`)}
$S docker compose -p ${shq(stack)} -f ${shq(`${dir}/compose.json`)} up -d
`;
    jlog.add(`$ docker compose up -d (${stack})\n`);
    const r = await run('bash -s', { timeoutMs, stdin: script, maxBytes: 64 * 1024, onData: (t) => jlog.add(t) });
    jlog.flush(); jlog.add(`[exit ${r.code}]\n`);
    if (r.code !== 0) throw new DeployError('INSTALL_FAILED', 502);
  }

  const cleanupDocker = async (c, { userId = null } = {}) => { try { await (await of(c.instanceId)).remove(c.instanceId, c.stack, { userId }); } catch { throw new DeployError('CLEANUP_FAILED', 502); } };
  const cleanupScript = (c) => {
    const dir = `${STACK_ROOT}/${c.stack}`;
    return `if [ "$(id -u)" = 0 ]; then S=; else S="sudo -n"; fi\nif [ -f ${shq(`${dir}/compose.json`)} ] || $S test -f ${shq(`${dir}/compose.json`)}; then $S docker compose -p ${shq(c.stack)} -f ${shq(`${dir}/compose.json`)} down -v || exit 1; fi\n$S rm -rf ${shq(dir)}\n`;
  };

  return { available: () => providers().length > 0, hosts: () => new Set(providers().map((e) => e.moduleId)), validate, preview, deployDocker, deploySsh, cleanupDocker, cleanupScript };
}
