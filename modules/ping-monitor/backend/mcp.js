import { performCheck, probeTarget, snapshot } from './check.js';
import { stateOf } from './state.js';

// ctx.instance est déjà résolu et autorisé par le cœur ; config sans secret dans ce module.
export async function getStatus(_args, ctx) {
  return { instanceId: ctx.instance.id, name: ctx.instance.name, target: { kind: ctx.instance.config.kind, host: ctx.instance.config.host, port: ctx.instance.config.port ?? null }, ...snapshot(ctx.instance.id) };
}

export async function getHistory(args, ctx) {
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 120);
  return { instanceId: ctx.instance.id, samples: stateOf(ctx.instance.id).samples.slice(-limit).reverse() };
}

export async function checkNow(_args, ctx) {
  return performCheck(ctx.instance, ctx);
}

// Outil `noInstance` : ctx.instance = null, la cible vient des arguments.
export async function probe(args, ctx) {
  return probeTarget(args, ctx);
}
