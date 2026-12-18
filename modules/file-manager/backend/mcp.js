// Outils MCP : mêmes arguments quel que soit le stockage. L'appelant est toujours marqué `ai` ; ctx.storage applique le droit effectif.
import { Readable } from 'node:stream';

const MAX_TEXT = 256 * 1024;
const WAIT_MS = 20_000;
const callerOf = (ctx) => ({ role: ctx.principal?.role ?? null, ai: true });
const fail = (code) => Object.assign(new Error(code), { code });

/** Le LLM passe souvent le nom affiché (« GridFS - Web ») au lieu de la référence : on accepte la référence exacte, sinon un nom unique (insensible à la casse). */
async function resolveRef(ctx, value) {
  const wanted = String(value ?? '').trim();
  const all = await ctx.storage.list(callerOf(ctx));
  if (all.some((s) => s.ref === wanted)) return wanted;
  const key = wanted.toLowerCase();
  const byName = all.filter((s) => String(s.name).toLowerCase() === key);
  if (byName.length === 1) return byName[0].ref;
  if (byName.length > 1) throw fail('INVALID_INPUT'); // nom ambigu : utiliser la référence de file_manager_list_storages
  return wanted; // inconnu : open() répond NOT_FOUND
}

async function withStorage(ctx, ref, opts, fn) {
  const resolved = await resolveRef(ctx, ref);
  const h = await ctx.storage.open(callerOf(ctx), resolved, opts);
  try { return await fn(h, resolved); } finally { await h.close().catch(() => {}); }
}
const audit = (ctx, action, storage, path) => ctx.events.emit('file-manager.operation', { action, storage, path: String(path).slice(0, 500), by: 'mcp' }, { persist: true });

export function createMcp(transfers) {
  const transfer = (move) => async (args, ctx) => {
    const caller = callerOf(ctx);
    const conflict = args.conflict ?? 'error';
    const { view, done } = transfers.start({ caller, by: 'mcp', from: await resolveRef(ctx, args.storage), to: await resolveRef(ctx, args.toStorage), items: [{ from: args.from, to: args.to }], move, conflict });
    let timer;
    const v = await Promise.race([done, new Promise((r) => { timer = setTimeout(() => r(transfers.get(view.id)), WAIT_MS); })]);
    clearTimeout(timer);
    return summary(v);
  };
  const summary = (v) => ({ transferId: v.id, status: v.status, files: v.files, skipped: v.skipped, bytes: v.bytes, ...(v.error ? { error: v.error } : {}) });

  return {
    listStorages: async (_args, ctx) => (await ctx.storage.list(callerOf(ctx))).map(({ ref, ...s }) => ({ storage: ref, ...s })),
    list: (args, ctx) => withStorage(ctx, args.storage, {}, async (h) => {
      const entries = await h.listAll(args.path ?? '');
      return { total: entries.length, entries: entries.slice(0, 500), ...(entries.length > 500 ? { truncated: true } : {}) };
    }),
    stat: (args, ctx) => withStorage(ctx, args.storage, {}, (h) => h.stat(args.path)),
    search: (args, ctx) => withStorage(ctx, args.storage, {}, (h) => h.search(args.path ?? '', args.query, { limit: 100, signal: ctx.signal })),
    readText: (args, ctx) => withStorage(ctx, args.storage, {}, async (h) => {
      const { stream, size } = await h.read(args.path);
      try {
        if (size > MAX_TEXT) throw fail('TOO_LARGE');
        const chunks = []; let n = 0;
        for await (const c of stream) {
          n += c.length;
          if (n > MAX_TEXT) throw fail('TOO_LARGE');
          chunks.push(Buffer.from(c));
        }
        const buf = Buffer.concat(chunks);
        if (buf.includes(0)) throw fail('UNSUPPORTED');
        return { path: args.path, size: n, content: buf.toString('utf8') };
      } finally { stream.destroy?.(); }
    }),
    mkdir: (args, ctx) => withStorage(ctx, args.storage, { write: true }, async (h, ref) => {
      await h.mkdir(args.path);
      audit(ctx, 'mkdir', ref, args.path);
      return { ok: true };
    }),
    writeText: (args, ctx) => withStorage(ctx, args.storage, { write: true }, async (h, ref) => {
      const buf = Buffer.from(args.content, 'utf8');
      if (buf.length > MAX_TEXT) throw fail('TOO_LARGE');
      await h.write(args.path, Readable.from([buf]), { overwrite: args.overwrite === true, size: buf.length, signal: ctx.signal });
      audit(ctx, 'write', ref, args.path);
      return { ok: true, size: buf.length };
    }),
    rename: (args, ctx) => withStorage(ctx, args.storage, { write: true }, async (h, ref) => {
      await h.rename(args.from, args.to);
      audit(ctx, 'rename', ref, `${args.from} → ${args.to}`);
      return { ok: true };
    }),
    remove: (args, ctx) => withStorage(ctx, args.storage, { write: true }, async (h, ref) => {
      await h.remove(args.path, { recursive: args.recursive === true, signal: ctx.signal });
      audit(ctx, 'delete', ref, args.path);
      return { ok: true };
    }),
    copy: transfer(false),
    move: transfer(true),
    transferStatus: async (args, ctx) => {
      const v = transfers.get(args.transferId);
      // Un transfert lancé depuis l'interface appartient à son utilisateur : l'IA ne suit que les siens.
      if (!v || v.by !== 'mcp') throw fail('NOT_FOUND');
      await ctx.storage.list(callerOf(ctx));
      return summary(v);
    },
  };
}
