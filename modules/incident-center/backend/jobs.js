// Tick 5 s : applique la config de l'instance unique, maintenance, corrélation tardive, expiration et escalade.
export async function tick(instance, ctx) {
  ctx.engine.setConfig(instance.config ?? {});
  await ctx.engine.tick();
  return { status: 'ok' };
}
