// Contexte du module conservé pour les outils MCP (qui ne reçoivent que l'instance appelée) : résolution de l'instance manager.
let moduleCtx = null;
export const bindCtx = (ctx) => { moduleCtx = ctx; };
export const resolveInstance = (id) => { if (!moduleCtx) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' }); return moduleCtx.getInstance(String(id)); };
