// Traefik déjà installé : un seul fichier nous appartient, `ologicos-<instance>.yml`, dans le dossier du « file provider ».
// `loc` (publishVia, hostRef, containerName, dynamicDir) vient de `normConfig` ou de l'état enregistré.
import { run } from './native.js';
import { TraefikError } from './validate.js';

const fileName = (id) => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(id))) throw new TraefikError('invalid_input', 'instanceId');
  return `ologicos-${id}.yml`;
};

async function container(ctx, loc) {
  const d = ctx.connectors.docker.client(await ctx.dockerHosts.resolve(loc.hostRef));
  const found = (await d.listContainers()).find((c) => c.Names?.includes(`/${loc.containerName}`));
  if (!found) throw new TraefikError('CONTAINER_NOT_FOUND');
  return { d, id: found.Id };
}

async function putDocker(ctx, instanceId, loc, content) {
  const { d, id } = await container(ctx, loc);
  try { await d.putArchive(id, { path: loc.dynamicDir, files: [{ name: fileName(instanceId), content, mode: 0o644 }] }); }
  catch { throw new TraefikError('DIR_NOT_WRITABLE'); } // dossier absent ou monté en lecture seule
}

export async function apply(ctx, instanceId, loc, files) {
  if (loc.publishVia === 'docker') return putDocker(ctx, instanceId, loc, files.dynamic.content);
  const data = Buffer.from(files.dynamic.content, 'utf8').toString('base64');
  // Lisible comme le reste du dossier : Traefik ne tourne pas toujours en root.
  await run(ctx, loc, `set -e
D='${loc.dynamicDir}'
[ -d "$D" ] || exit 18
F="$D/${fileName(instanceId)}"
echo '${data}' | base64 -d > "$F.tmp"
chown --reference="$D" "$F.tmp" 2>/dev/null || true
if [ -n "$(find "$D" -maxdepth 0 -perm -004)" ]; then chmod 644 "$F.tmp"; else chmod 640 "$F.tmp"; fi
mv -f "$F.tmp" "$F"
`);
}

/** Retire la publication. Docker : l'API n'efface pas de fichier, il est vidé. */
export async function uninstall(ctx, instanceId, loc) {
  if (loc.publishVia === 'docker') return putDocker(ctx, instanceId, loc, '{}\n');
  await run(ctx, loc, `rm -f '${loc.dynamicDir}/${fileName(instanceId)}'\n`);
}

export async function logs(ctx, instanceId, loc, { tail }) {
  if (loc.publishVia !== 'docker') throw new TraefikError('NO_LOGS');
  const { d, id } = await container(ctx, loc);
  return (await d.logs(id, { tail })).lines.map((l) => l.text);
}
