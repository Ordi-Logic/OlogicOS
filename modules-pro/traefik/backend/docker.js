// Cible Docker : conteneur officiel `traefik`, configuration déposée dans un volume nommé par `putArchive` (jamais de socket monté).
import { renderEnv } from './render.js';
import { TraefikError } from './validate.js';

export const DIR = '/etc/traefik';
const names = (id) => ({ container: `ologicos-traefik-${id}`, volume: `ologicos-traefik-${id}` });

async function client(ctx, cfg) {
  const target = await ctx.dockerHosts.resolve(cfg.hostRef);
  return { d: ctx.connectors.docker.client(target), host: target.host ?? null };
}
export const address = async (ctx, cfg) => (await ctx.dockerHosts.resolve(cfg.hostRef)).host ?? null;

const find = async (d, container) => (await d.listContainers()).find((c) => c.Names?.includes(`/${container}`)) ?? null;

/** Écrit la configuration ; recrée le conteneur si `recreate` (changement de configuration statique, de version ou de jeton). */
export async function apply(ctx, instanceId, cfg, files, { recreate }) {
  const { d } = await client(ctx, cfg);
  const { container, volume } = names(instanceId);
  const existing = await find(d, container);
  if (existing && !recreate) {
    await d.putArchive(existing.Id, { path: DIR, files: [files.dynamic] });
    if (existing.State !== 'running') await d.start(existing.Id);
    return;
  }
  const image = `traefik:v${cfg.version}`;
  await d.pullImage(image);
  if (existing) await d.remove(existing.Id, { force: true }); // le volume (certificats ACME) est conservé
  await d.createVolume({ Name: volume, Labels: { 'ologicos.module': 'traefik' } });
  const ports = [...[cfg.httpPort, cfg.httpsPort, cfg.apiPort].map((p) => `${p}/tcp`), ...(cfg.extraPorts ?? []).map((x) => `${x.port}/${x.proto}`)];
  const { id } = await d.createContainer({
    name: container,
    Image: image,
    Cmd: [`--configFile=${DIR}/traefik.yml`],
    Env: Object.entries(renderEnv(cfg)).map(([k, v]) => `${k}=${v}`),
    Labels: { 'ologicos.module': 'traefik', 'ologicos.instance': String(instanceId) },
    ExposedPorts: Object.fromEntries(ports.map((p) => [p, {}])),
    HostConfig: { Binds: [`${volume}:${DIR}`], RestartPolicy: { Name: 'unless-stopped' }, PortBindings: Object.fromEntries(ports.map((p) => [p, [{ HostPort: p.split('/')[0] }]])) },
  });
  await d.putArchive(id, { path: DIR, files: [files.static, files.dynamic] });
  await d.start(id);
}

export async function uninstall(ctx, instanceId, cfg) {
  const { d } = await client(ctx, cfg);
  const existing = await find(d, names(instanceId).container);
  if (existing) await d.remove(existing.Id, { force: true });
}

export async function logs(ctx, instanceId, cfg, { tail }) {
  const { d } = await client(ctx, cfg);
  const existing = await find(d, names(instanceId).container);
  if (!existing) throw new TraefikError('NOT_INSTALLED');
  return (await d.logs(existing.Id, { tail })).lines.map((l) => l.text);
}
