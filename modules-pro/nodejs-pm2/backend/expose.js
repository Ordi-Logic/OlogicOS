// Une exposition par projet (registre d'exposition du cœur, entrée `dynamic`). La base ne garde que { app, uid, port } :
// Traefik reste correct même machine injoignable. `uid` change si un projet est supprimé puis recréé, pour qu'un nouveau
// projet de même nom n'hérite jamais de l'exposition précédente.
import { randomBytes } from 'node:crypto';
import { normConfig, hostPortOf } from './validate.js';
import { resolveHost } from './hosts.js';

const col = (ctx, instance) => ctx.db.forInstance(instance.id).collection('projects');

export async function syncProjects(ctx, instance, apps) {
  try {
    const c = col(ctx, instance);
    const stored = await c.find({}).toArray();
    for (const a of apps) {
      const port = a.settings?.port ?? null;
      const known = stored.find((s) => s.app === a.name);
      if (!known) await c.insertOne({ app: a.name, uid: randomBytes(3).toString('hex'), port });
      else if (known.port !== port) await c.updateOne({ app: a.name }, { $set: { port } });
    }
    for (const s of stored) if (!apps.some((a) => a.name === s.app)) await c.deleteOne({ app: s.app });
  } catch { /* base indisponible : l'exposition suivra au prochain relevé */ }
}

export const exposeId = (p) => `${p.app.slice(0, 30)}-${p.uid}`;

/** Hook `register().exposures`. */
export async function exposures(ctx, instance) {
  const cfg = normConfig(instance.config);
  const stored = await col(ctx, instance).find({}).toArray();
  if (!stored.length) return [];
  const { address } = await resolveHost(ctx, cfg);
  return stored.flatMap((p) => {
    const port = p.port && hostPortOf(cfg, p.port);
    return port ? [{ id: exposeId(p), app: p.app, label: p.app, host: address, port, subdomain: p.app.replaceAll('_', '-') }] : [];
  });
}
