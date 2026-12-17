import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { assertSafeHost, validateHttpUrl } from '../../integrations/net-guard.js';
import { StorageError, toStorageError } from '../errors.js';
import { join, basename, dirname } from '../paths.js';

const BY_STATUS = { 401: 'AUTH', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 405: 'EXISTS', 409: 'NOT_FOUND', 412: 'EXISTS', 413: 'TOO_LARGE', 423: 'FORBIDDEN', 507: 'QUOTA' };
const PROPFIND = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>';

/** WebDAV (Nextcloud, ownCloud, Synology…). `endpoint` = URL du dossier racine. Les redirections ne sont pas suivies. */
export async function create(cfg) {
  if (!cfg.endpoint || validateHttpUrl(cfg.endpoint)) throw new StorageError('INVALID_TARGET');
  const root = new URL(cfg.endpoint);
  await assertSafeHost(root.hostname).catch((e) => { throw toStorageError(e); });
  const rootPath = root.pathname.replace(/\/+$/, '');
  const { fetch, Agent } = await import('undici');
  const { XMLParser } = await import('fast-xml-parser');
  const xml = new XMLParser({ removeNSPrefix: true, parseTagValue: false, processEntities: true, isArray: (name) => name === 'response' || name === 'propstat' });
  const agent = new Agent({ connect: { timeout: 10_000, rejectUnauthorized: cfg.allowSelfSigned !== true } });
  const auth = cfg.username ? { authorization: `Basic ${Buffer.from(`${cfg.username}:${cfg.password ?? ''}`).toString('base64')}` } : {};
  const url = (p, dir = false) => `${root.origin}${rootPath}/${p ? p.split('/').map(encodeURIComponent).join('/') + (dir ? '/' : '') : ''}`;

  async function request(method, target, { headers = {}, body, signal, ok = [200, 201, 204, 207] } = {}) {
    let res;
    try {
      res = await fetch(target, { method, headers: { ...auth, ...headers }, body, signal, dispatcher: agent, redirect: 'manual', ...(body && typeof body !== 'string' ? { duplex: 'half' } : {}) });
    } catch (e) {
      if (signal?.aborted) throw new StorageError('ABORTED');
      throw toStorageError(e?.cause ?? e);
    }
    if (!ok.includes(res.status)) {
      await res.body?.cancel().catch(() => {});
      throw new StorageError(BY_STATUS[res.status] ?? 'FAILED');
    }
    return res;
  }

  async function propfind(p, depth) {
    const res = await request('PROPFIND', url(p), { headers: { depth: String(depth), 'content-type': 'application/xml' }, body: PROPFIND, ok: [207] });
    let doc;
    try { doc = xml.parse(await res.text()); } catch (e) { throw new StorageError('FAILED', { cause: e }); }
    return (doc.multistatus?.response ?? []).map((r) => {
      const props = (r.propstat ?? []).find((s) => !s.status || / 200 /.test(`${s.status} `))?.prop ?? {};
      const isDir = typeof props.resourcetype === 'object' && props.resourcetype !== null && 'collection' in props.resourcetype;
      let href = String(r.href ?? '');
      try { href = decodeURIComponent(new URL(href, root).pathname); } catch { /* comparé tel quel */ }
      const size = Number(props.getcontentlength);
      const date = props.getlastmodified ? new Date(props.getlastmodified) : null;
      return { href: href.replace(/\/+$/, ''), type: isDir ? 'dir' : 'file', size: !isDir && Number.isFinite(size) ? size : null, modifiedAt: date && !Number.isNaN(date.getTime()) ? date : null };
    });
  }
  const stat = async (p) => {
    const [e] = await propfind(p, 0);
    if (!e) throw new StorageError('NOT_FOUND');
    return { name: basename(p), path: p, type: e.type, size: e.size, modifiedAt: e.modifiedAt };
  };
  const move = (from, to, overwrite) => request('MOVE', url(from), { headers: { destination: url(to), overwrite: overwrite ? 'T' : 'F' } });

  return {
    capabilities: { mkdir: 'native', rename: 'native', serverCopy: false, mtime: true },
    async list(p) {
      const self = decodeURIComponent(new URL(url(p)).pathname).replace(/\/+$/, '');
      const items = await propfind(p, 1);
      const me = items.find((e) => e.href === self);
      if (me && me.type !== 'dir') throw new StorageError('NOT_DIR');
      const entries = [];
      for (const e of items) {
        // Seuls les enfants directs du dossier demandé : un href étranger renvoyé par le serveur est ignoré.
        if (!e.href.startsWith(`${self}/`)) continue;
        const name = e.href.slice(self.length + 1);
        if (!name || name.includes('/') || name === '..') continue;
        entries.push({ name, path: join(p, name), type: e.type, size: e.size, modifiedAt: e.modifiedAt });
      }
      return { entries, cursor: null };
    },
    stat,
    async read(p, { signal } = {}) {
      const res = await request('GET', url(p), { signal, headers: { 'accept-encoding': 'identity' }, ok: [200] });
      const size = Number(res.headers.get('content-length') ?? NaN);
      return { stream: res.body ? Readable.fromWeb(res.body) : Readable.from([]), size: Number.isFinite(size) ? size : null };
    },
    async write(p, stream, { size = null, signal } = {}) {
      const tmp = join(dirname(p), `.ologicos-tmp-${randomBytes(6).toString('hex')}`);
      try {
        const res = await request('PUT', url(tmp), { body: size === 0 ? '' : stream, signal, headers: size !== null ? { 'content-length': String(size) } : {} });
        await res.body?.cancel().catch(() => {});
        if (size === 0) stream.resume?.();
        await move(tmp, p, true);
      } catch (e) {
        await request('DELETE', url(tmp)).catch(() => {});
        throw signal?.aborted ? new StorageError('ABORTED') : toStorageError(e);
      }
    },
    async mkdir(p) { await request('MKCOL', url(p, true)); },
    async rename(from, to) { await move(from, to, false); },
    async remove(p) {
      // DELETE est récursif en WebDAV : un dossier n'est effacé que s'il est vide.
      const st = await stat(p);
      if (st.type === 'dir' && (await this.list(p)).entries.length) throw new StorageError('NOT_EMPTY');
      await request('DELETE', url(p, st.type === 'dir'));
    },
    async close() { await agent.close().catch(() => {}); },
  };
}
