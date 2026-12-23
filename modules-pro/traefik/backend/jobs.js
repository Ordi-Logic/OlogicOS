import { bound } from './bound.js';

// Santé + réconciliation : rattrape les changements d'hôte/port des services exposés et les modifications de configuration.
export async function health(instance, ctx) {
  const { service, seen } = bound(ctx);
  const inst = await ctx.getInstance(instance.id);
  seen.add(inst.id);
  try { await service.apply(inst, { onlyIfChanged: true }); } catch { /* signalé par événement `apply_failed` */ }
  return service.health(inst);
}
