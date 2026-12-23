// Unique point d'exécution distante. Natif : sur la machine SSH. Docker : dans le conteneur géré, par `docker exec` sur la
// machine SSH ou par l'API Docker de l'hôte déclaré. Les arguments injectés dans un script passent par `q()`.
import { PmError, normConfig } from './validate.js';
import { resolveHost } from './hosts.js';

export const q = (s) => `'${String(s).replaceAll('\'', '\'\\\'\'')}'`;
const MAX_OUTPUT = 4 * 1024 * 1024;

/** Commande SSH finale. `host: true` force l'exécution sur la machine même en mode Docker (gestion du conteneur). */
export function commandFor(cfg, script, { host = false, root = false } = {}) {
  if (cfg.runtime === 'docker' && !host) return `docker exec -i ${root ? '-u root ' : ''}${q(cfg.containerName)} bash -c ${q(script)}`;
  if (root) return `if [ "$(id -u)" = 0 ]; then bash -c ${q(script)}; else sudo -n bash -c ${q(script)}; fi`;
  return `bash -lc ${q(script)}`;
}

async function execute(ctx, cfg, script, { stdin, timeoutMs, onData, host, root }) {
  const h = await resolveHost(ctx, cfg);
  if (!h.docker) return ctx.connectors.ssh.exec(h.target, commandFor(cfg, script, { host, root }), { stdin, timeoutMs, onData, maxBytes: MAX_OUTPUT });
  return ctx.connectors.docker.client(h.target).exec(cfg.containerName, { cmd: ['bash', '-c', script], user: root ? 'root' : 'node', stdin, timeoutMs, onData, maxBytes: MAX_OUTPUT });
}

/** Exécute un script. Code de sortie non nul → PmError(`failCode`) portant la fin de la sortie (jamais journalisée). */
export async function run(ctx, instance, script, { stdin, timeoutMs = 30_000, onData, host, root, allowFail = false, failCode = 'COMMAND_FAILED' } = {}) {
  const cfg = normConfig(instance.config);
  let r;
  try {
    r = await execute(ctx, cfg, script, { stdin, timeoutMs, onData, host, root });
  } catch (e) {
    // API Docker : 404 = conteneur absent, 409 = conteneur arrêté.
    if (cfg.hostKind === 'docker' && ['NOT_FOUND', 'CONFLICT'].includes(e.code)) throw new PmError('CONTAINER_MISSING');
    throw new PmError(e.code ?? 'CONNECT');
  }
  if (r.code !== 0 && !allowFail) {
    const text = `${r.stderr}\n${r.stdout}`;
    const code = /No such container|is not running/.test(text) && cfg.runtime === 'docker' && !host ? 'CONTAINER_MISSING'
      : /a password is required|sudo: not found/.test(text) ? 'SUDO_REQUIRED'
      : /docker: (command )?not found|Cannot connect to the Docker daemon|permission denied while trying to connect/.test(text) ? 'DOCKER_UNAVAILABLE'
      : r.code === 124 ? 'TIMEOUT' : r.code === 127 ? 'TOOL_MISSING' : failCode;
    throw new PmError(code, text.trim().slice(-2000));
  }
  return r;
}

/** Exécute un programme Node sur la cible et lit sa dernière ligne JSON. */
export async function runNode(ctx, instance, program, args = [], opts = {}) {
  const r = await run(ctx, instance, `node -e ${q(program)} -- ${args.map(q).join(' ')}`, opts);
  const line = r.stdout.trim().split('\n').pop();
  try { return JSON.parse(line); } catch { throw new PmError('PROTOCOL'); }
}
