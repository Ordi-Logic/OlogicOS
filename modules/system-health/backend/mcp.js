import { collectMetrics, lastMetrics } from './collect.js';

export async function getMetrics(_args, ctx) {
  let m = lastMetrics.get(ctx.instance.id);
  if (!m) { m = (await collectMetrics(ctx.instance)).metrics; lastMetrics.set(ctx.instance.id, m); }
  return { instanceId: ctx.instance.id, name: ctx.instance.name, ...m };
}
