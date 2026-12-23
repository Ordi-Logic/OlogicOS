// Un service par contexte de module (les handlers reçoivent des copies de `ctx` : la clé est la base du module).
const registry = new WeakMap();
export const bind = (ctx, value) => registry.set(ctx.db, value);
export const bound = (ctx) => registry.get(ctx.db);
