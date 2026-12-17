// Outil MCP : modification ciblée d'un fichier texte. L'appelant est toujours marqué `ai` ; ctx.storage applique le droit effectif.
import { replaceText } from './files.js';

export function createMcp() {
  return {
    replaceText: async (args, ctx) => {
      const h = await ctx.storage.open({ role: ctx.principal?.role ?? null, ai: true }, args.storage, { write: true });
      try {
        const { size } = await replaceText(h, args.path, args.find, args.replace);
        ctx.events.emit('file-editor.save', { storage: args.storage, path: String(args.path).slice(0, 500), by: 'mcp' }, { persist: true });
        return { ok: true, size };
      } finally { await h.close().catch(() => {}); }
    },
  };
}
