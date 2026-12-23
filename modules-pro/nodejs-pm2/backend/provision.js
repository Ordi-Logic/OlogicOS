// Détection et installation des prérequis : Node/PM2 sur la machine (natif) ou conteneur dédié (Docker).
import { PmError, normConfig } from './validate.js';
import { run, q } from './runner.js';
import { resolveHost } from './hosts.js';

const MODULE = 'nodejs-pm2';
const LABEL = `ologicos.module=${MODULE}`;
const parse = (text) => Object.fromEntries(text.split('\n').map((l) => l.split('=')).filter((p) => p.length > 1).map(([k, ...v]) => [k, v.join('=').trim()]));
const dockerClient = async (ctx, cfg) => ctx.connectors.docker.client((await resolveHost(ctx, cfg)).target);
const inspect = async (d, name) => { try { return await d.inspect(name); } catch (e) { if (e.code === 'NOT_FOUND') return null; throw new PmError(e.code ?? 'CONNECT'); } };
const inContainer = async (ctx, instance) => parse((await run(ctx, instance, 'echo "node=$(node -v 2>/dev/null)"; echo "pm2=$(pm2 -v 2>/dev/null | tail -1)"')).stdout);

async function detectDocker(ctx, instance, cfg) {
  let docker = null; let container = null;
  if (cfg.hostKind === 'docker') {
    const d = await dockerClient(ctx, cfg);
    try { docker = (await d.version()).Version ?? null; } catch (e) { throw new PmError(e.code ?? 'DOCKER_UNAVAILABLE'); }
    container = (await inspect(d, cfg.containerName))?.State?.Status ?? null;
  } else {
    const r = parse((await run(ctx, instance, `echo "docker=$(docker version --format '{{.Server.Version}}' 2>/dev/null)"
echo "container=$(docker inspect --format '{{.State.Status}}' ${q(cfg.containerName)} 2>/dev/null)"`, { host: true })).stdout);
    docker = r.docker || null; container = r.container || null;
  }
  const running = container === 'running';
  const inner = running ? await inContainer(ctx, instance) : {};
  return { runtime: 'docker', docker, container, node: inner.node || null, pm2: inner.pm2 || null, ready: running && !!inner.pm2 };
}

export async function detect(ctx, instance) {
  const cfg = normConfig(instance.config);
  if (cfg.runtime === 'docker') return detectDocker(ctx, instance, cfg);
  const r = parse((await run(ctx, instance, `echo "node=$(node -v 2>/dev/null)"
echo "npm=$(npm -v 2>/dev/null)"
echo "pm2=$(command -v pm2 >/dev/null && pm2 -v 2>/dev/null | tail -1)"
echo "unzip=$(command -v unzip)"
echo "boot=$(systemctl is-enabled "pm2-$(id -un)" 2>/dev/null)"
echo "root=$([ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null && echo yes)"
echo "base=$([ -w ${q(cfg.baseDir)} ] && echo yes)"`)).stdout);
  return { runtime: 'native', node: r.node || null, npm: r.npm || null, pm2: r.pm2 || null, unzip: !!r.unzip, boot: r.boot === 'enabled', root: r.root === 'yes', baseWritable: r.base === 'yes', ready: !!r.node && !!r.pm2 && !!r.unzip && r.base === 'yes' };
}

export function nativeScript(cfg, user) {
  const u = q(user);
  return `set -e
export DEBIAN_FRONTEND=noninteractive
need_node() { ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt ${Number(cfg.nodeVersion)} ]; }
if command -v apt-get >/dev/null; then
  apt-get update -q
  apt-get install -y -q curl ca-certificates unzip
  if need_node; then curl -fsSL https://deb.nodesource.com/setup_${cfg.nodeVersion}.x | bash -; apt-get install -y -q nodejs; fi
elif command -v dnf >/dev/null; then
  dnf install -y -q curl ca-certificates unzip
  if need_node; then curl -fsSL https://rpm.nodesource.com/setup_${cfg.nodeVersion}.x | bash -; dnf install -y -q nodejs; fi
else
  echo "Unsupported distribution (apt or dnf required)"; exit 3
fi
command -v pm2 >/dev/null || npm install -g pm2 --no-audit --no-fund
home="$(getent passwd ${u} | cut -d: -f6)"
mkdir -p ${q(cfg.baseDir)}
chown ${u}: ${q(cfg.baseDir)}
if command -v systemctl >/dev/null; then pm2 startup systemd -u ${u} --hp "$home"; fi`;
}

export const dockerfile = (cfg) => `FROM node:${cfg.nodeVersion}-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends unzip procps && rm -rf /var/lib/apt/lists/* && npm install -g pm2 --no-audit --no-fund
RUN mkdir -p ${cfg.baseDir} && chown node:node ${cfg.baseDir}
ENV PM2_HOME=${cfg.baseDir}/.pm2
USER node
CMD ["sh", "-c", "pm2 resurrect; exec tail -f /dev/null"]
`;

export function dockerRunScript(cfg) {
  const name = q(cfg.containerName);
  const net = cfg.networkMode === 'host' ? '--network host' : cfg.publishedPorts.map((p) => `-p ${q(p)}`).join(' ');
  return `set -e
if docker inspect ${name} >/dev/null 2>&1; then
  [ "$(docker inspect --format '{{index .Config.Labels "ologicos.module"}}' ${name})" = ${MODULE} ] || { echo "CONTAINER_NOT_MANAGED"; exit 4; }
  docker rm -f ${name} >/dev/null
fi
docker run -d --init --restart unless-stopped --name ${name} --label ${q(LABEL)} -v ${q(`${cfg.containerName}-apps:${cfg.baseDir}`)} ${net} ${q(`ologicos-pm2:${cfg.nodeVersion}`)}`;
}

/** Conteneur créé par l'API Docker (pas de construction d'image possible sans dépôt git : PM2 est installé après démarrage). */
export function containerSpec(cfg) {
  const bindings = cfg.publishedPorts.map((p) => { const [host, rest] = p.split(':'); const [inner, proto = 'tcp'] = rest.split('/'); return [`${inner}/${proto}`, host]; });
  return {
    name: cfg.containerName, Image: `node:${cfg.nodeVersion}-bookworm-slim`,
    Cmd: ['sh', '-c', 'if command -v pm2 >/dev/null; then su node -c "pm2 resurrect"; fi; exec tail -f /dev/null'],
    Env: [`PM2_HOME=${cfg.baseDir}/.pm2`], Labels: { 'ologicos.module': MODULE },
    ExposedPorts: Object.fromEntries(bindings.map(([k]) => [k, {}])),
    HostConfig: {
      Init: true, Binds: [`${cfg.containerName}-apps:${cfg.baseDir}`], RestartPolicy: { Name: 'unless-stopped' },
      ...(cfg.networkMode === 'host' ? { NetworkMode: 'host' } : { PortBindings: Object.fromEntries(bindings.map(([k, host]) => [k, [{ HostPort: host }]])) }),
    },
  };
}

async function installDockerApi(ctx, instance, cfg, { step, write }) {
  const d = await dockerClient(ctx, cfg);
  const spec = containerSpec(cfg);
  try {
    step('image');
    await d.pullImage(spec.Image, { onProgress: (e) => { if (!e.current) write(`${e.id ?? ''} ${e.status}\n`); } });
    step('container');
    const existing = await inspect(d, cfg.containerName);
    if (existing) {
      if (existing.Config?.Labels?.['ologicos.module'] !== MODULE) throw new PmError('CONTAINER_NOT_MANAGED');
      await d.remove(cfg.containerName, { force: true }); // le volume des projets est conservé
    }
    await d.createVolume({ Name: `${cfg.containerName}-apps`, Labels: { 'ologicos.module': MODULE } });
    const { id } = await d.createContainer(spec);
    await d.start(id);
  } catch (e) { throw e instanceof PmError ? e : new PmError('CONTAINER_FAILED'); }
  step('packages');
  await run(ctx, instance, `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -q && apt-get install -y -q --no-install-recommends unzip procps
timeout -k 10 600 npm install -g pm2 --no-audit --no-fund
mkdir -p ${q(cfg.baseDir)} && chown node:node ${q(cfg.baseDir)}`, { root: true, timeoutMs: 20 * 60_000, onData: write, failCode: 'INSTALL_FAILED' });
  // Conteneur neuf : PM2 était absent au démarrage, les projets conservés dans le volume sont relancés ici.
  await run(ctx, instance, 'pm2 resurrect >/dev/null 2>&1 || true', { allowFail: true, timeoutMs: 120_000 });
}

/** Installe les prérequis. Le volume des projets est conservé lorsqu'un conteneur est recréé. */
export async function install(ctx, instance, io) {
  const { step, write } = io;
  const cfg = normConfig(instance.config);
  if (cfg.hostKind === 'docker') await installDockerApi(ctx, instance, cfg, io);
  else if (cfg.runtime === 'docker') {
    step('image');
    await run(ctx, instance, `docker build -t ${q(`ologicos-pm2:${cfg.nodeVersion}`)} - 2>&1`, { host: true, stdin: dockerfile(cfg), timeoutMs: 20 * 60_000, onData: write, failCode: 'INSTALL_FAILED' });
    step('container');
    await run(ctx, instance, dockerRunScript(cfg), { host: true, timeoutMs: 120_000, onData: write, failCode: 'CONTAINER_FAILED' });
  } else {
    step('packages');
    const { target } = await resolveHost(ctx, cfg);
    await run(ctx, instance, nativeScript(cfg, target.username), { root: true, timeoutMs: 20 * 60_000, onData: write, failCode: 'INSTALL_FAILED' });
    await run(ctx, instance, 'pm2 ping >/dev/null && pm2 save --force >/dev/null', { allowFail: true, timeoutMs: 60_000 });
  }
  return {};
}
