// FTP, WebDAV et SMB passent la même suite de conformité, contre de petits serveurs en mémoire (FTP, WebDAV) et un faux smbclient.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs/promises';
import { conformance, serviceFor, admin, put } from './conformance.js';
import { parseListing } from './drivers/smb.js';

/** Arborescence en mémoire : clé = chemin absolu, valeur = Buffer (fichier) ou null (dossier). */
function memfs() {
  const m = new Map([['/', null]]);
  const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  return {
    m, parent,
    children: (p) => [...m.keys()].filter((k) => k !== '/' && parent(k) === p),
    move(from, to) {
      for (const k of [...m.keys()].filter((k) => k === from || k.startsWith(`${from}/`))) { m.set(to + k.slice(from.length), m.get(k)); m.delete(k); }
    },
    remove(p) { for (const k of [...m.keys()].filter((k) => k === p || k.startsWith(`${p}/`))) m.delete(k); },
  };
}
const openWith = (type, config, opts) => () => serviceFor(type, config, opts).open(admin, 'test:1', { write: true });
const openOptions = (type, config, opts) => serviceFor(type, config, opts).open(admin, 'test:1', { write: true });

async function ftpServer(tree) {
  const sockets = new Set();
  const server = net.createServer((ctl) => {
    sockets.add(ctl); ctl.on('error', () => {}); ctl.on('close', () => sockets.delete(ctl));
    let data = null; let dataConn = null; let from = null; let user = null;
    const say = (s) => { if (!ctl.destroyed) ctl.write(`${s}\r\n`); };
    const passive = () => new Promise((resolve) => {
      data?.close();
      let got; dataConn = new Promise((r) => { got = r; });
      data = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); s.on('close', () => sockets.delete(s)); data.close(); got(s); });
      data.listen(0, '127.0.0.1', () => resolve(data.address().port));
    });
    const handle = async (raw) => {
      const sp = raw.indexOf(' ');
      const cmd = (sp < 0 ? raw : raw.slice(0, sp)).toUpperCase();
      const arg = sp < 0 ? '' : raw.slice(sp + 1);
      const path = (a) => a.replace(/\/+$/, '') || '/';
      switch (cmd) {
        case 'USER': user = arg; return say('331 password');
        case 'PASS': return say(user === 'bob' && arg === 'secret' ? '230 ok' : '530 refused');
        case 'FEAT': return say('211-Features\r\n MLST type*;size*;modify*;\r\n211 End');
        case 'PWD': return say('257 "/" is current');
        case 'TYPE': case 'STRU': case 'OPTS': case 'NOOP': return say('200 ok');
        case 'EPSV': return say(`229 Entering Extended Passive Mode (|||${await passive()}|)`);
        case 'PASV': { const p = await passive(); return say(`227 Entering Passive Mode (127,0,0,1,${p >> 8},${p & 255})`); }
        case 'LIST': case 'MLSD': {
          const dir = path(arg.replace(/^-a\s*/, '') || '/');
          say('150 listing');
          const s = await dataConn;
          s.end(tree.children(dir).map((k) => {
            const v = tree.m.get(k);
            return `type=${v === null ? 'dir' : 'file'};size=${v?.length ?? 0};modify=20261217180000; ${k.slice(k.lastIndexOf('/') + 1)}\r\n`;
          }).join(''), () => say('226 done'));
          return;
        }
        case 'RETR': {
          if (!tree.m.get(path(arg))) return say('550 no such file');
          say('150 sending');
          (await dataConn).end(tree.m.get(path(arg)), () => say('226 done'));
          return;
        }
        case 'STOR': {
          say('150 receiving');
          const s = await dataConn;
          const chunks = [];
          tree.m.set(path(arg), Buffer.alloc(0));
          s.on('data', (c) => chunks.push(c));
          s.on('end', () => { if (tree.m.has(path(arg))) tree.m.set(path(arg), Buffer.concat(chunks)); say('226 stored'); });
          return;
        }
        case 'MKD': tree.m.set(path(arg), null); return say('257 created');
        case 'RMD': case 'DELE': if (!tree.m.has(path(arg))) return say('550 no such file'); tree.remove(path(arg)); return say('250 ok');
        case 'RNFR': if (!tree.m.has(path(arg))) return say('550 no such file'); from = path(arg); return say('350 ready');
        case 'RNTO': tree.move(from, path(arg)); return say('250 renamed');
        case 'QUIT': say('221 bye'); return ctl.end();
        default: return say('502 not implemented');
      }
    };
    let buf = ''; let chain = Promise.resolve();
    ctl.on('data', (c) => {
      buf += c.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); chain = chain.then(() => handle(l)); }
    });
    ctl.on('close', () => data?.close());
    say('220 ready');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => { server.close(); for (const s of sockets) s.destroy(); } };
}

test('ftp : conformité', async (t) => {
  const srv = await ftpServer(memfs());
  try { await conformance(t, openWith('ftp', { host: '127.0.0.1', port: srv.port, username: 'bob', password: 'secret' }, { deps: { timeoutMs: 3000 } })); } finally { srv.close(); }
});
test('ftp : identifiants refusés → AUTH', async () => {
  const srv = await ftpServer(memfs());
  try { await assert.rejects(openOptions('ftp', { host: '127.0.0.1', port: srv.port, username: 'bob', password: 'non' }), (e) => e.code === 'AUTH'); } finally { srv.close(); }
});

async function davServer(tree) {
  const server = http.createServer((req, res) => {
    req.on('error', () => {});
    if (req.headers.authorization !== `Basic ${Buffer.from('bob:secret').toString('base64')}`) { res.writeHead(401).end(); return req.resume(); }
    const at = (u) => decodeURIComponent(new URL(u, 'http://x').pathname).replace(/^\/dav/, '').replace(/\/+$/, '') || '/';
    const p = at(req.url);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const reply = (status, body = '') => res.writeHead(status).end(body);
      if (req.method === 'PUT') { tree.m.set(p, Buffer.concat(chunks)); return reply(201); }
      if (req.method === 'MKCOL') { if (tree.m.has(p)) return reply(405); tree.m.set(p, null); return reply(201); }
      if (!tree.m.has(p)) return reply(404);
      if (req.method === 'GET') return reply(200, tree.m.get(p));
      if (req.method === 'DELETE') { tree.remove(p); return reply(204); }
      if (req.method === 'MOVE') {
        const to = at(req.headers.destination);
        if (tree.m.has(to) && req.headers.overwrite === 'F') return reply(412);
        tree.remove(to); tree.move(p, to); return reply(201);
      }
      const one = (k) => {
        const v = tree.m.get(k);
        const href = `/dav${k === '/' ? '' : k.split('/').map(encodeURIComponent).join('/')}${v === null ? '/' : ''}`;
        return `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${v === null ? '<D:resourcetype><D:collection/></D:resourcetype>' : `<D:resourcetype/><D:getcontentlength>${v.length}</D:getcontentlength>`}<D:getlastmodified>Thu, 17 Dec 2026 18:00:00 GMT</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
      };
      const keys = [p, ...(req.headers.depth === '1' ? tree.children(p) : [])];
      return reply(207, `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${keys.map(one).join('')}</D:multistatus>`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { endpoint: `http://127.0.0.1:${server.address().port}/dav`, close: () => { server.close(); server.closeAllConnections(); } };
}

test('webdav : conformité', async (t) => {
  const srv = await davServer(memfs());
  try { await conformance(t, openWith('webdav', { endpoint: srv.endpoint, username: 'bob', password: 'secret' })); } finally { srv.close(); }
});
test('webdav : identifiants refusés → AUTH ; cible interdite refusée', async () => {
  const srv = await davServer(memfs());
  try {
    const h = await openOptions('webdav', { endpoint: srv.endpoint, username: 'bob', password: 'non' });
    await assert.rejects(h.listAll(''), (e) => e.code === 'AUTH');
    await h.close();
    await assert.rejects(openOptions('webdav', { endpoint: 'http://169.254.169.254/latest' }), (e) => e.code === 'INVALID_TARGET');
  } finally { srv.close(); }
});

/** Faux smbclient : interprète les quelques commandes émises par le pilote sur une arborescence en mémoire. */
function fakeSmbclient(tree, calls) {
  const date = 'Thu Dec 17 18:00:00 2026';
  const fail = (status) => Object.assign(new Error('exit 1'), { code: 1, stdout: `${status} on request\n`, stderr: '' });
  const norm = (p) => p.replace(/\/+$/, '') || '/';
  return async (file, args, opts) => {
    calls.push({ file, args });
    assert.equal(file, 'smbclient');
    assert.ok(!args.some((a) => a.includes('secret')), 'mot de passe en argument');
    const auth = await fs.readFile(args[args.indexOf('-A') + 1], 'utf8');
    if (!auth.includes('password = secret')) throw fail('session setup failed: NT_STATUS_LOGON_FAILURE');
    const cmd = args[args.indexOf('-c') + 1];
    const [a, b] = [...cmd.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    const verb = cmd.split(' ')[0];
    if (verb === 'cd') {
      const dir = norm(a);
      if (tree.m.get(dir) !== null) throw fail('cd: NT_STATUS_OBJECT_NAME_NOT_FOUND');
      const rows = tree.children(dir).map((k) => `  ${k.slice(k.lastIndexOf('/') + 1).padEnd(35)}${(tree.m.get(k) === null ? 'D' : 'A').padStart(3)}${String(tree.m.get(k)?.length ?? 0).padStart(9)}  ${date}`);
      return { stdout: [`  .                                   D        0  ${date}`, ...rows, '', '\t\t999 blocks of size 1024. 500 blocks available'].join('\n'), stderr: '' };
    }
    if (verb === 'put') {
      const data = await fs.readFile(a);
      if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      tree.m.set(norm(b), data);
    } else if (verb === 'get') {
      if (!tree.m.get(norm(a))) throw fail('NT_STATUS_OBJECT_NAME_NOT_FOUND');
      await fs.writeFile(b, tree.m.get(norm(a)));
    } else if (verb === 'mkdir') tree.m.set(norm(a), null);
    else if (verb === 'rename') { if (!tree.m.has(norm(a))) throw fail('NT_STATUS_OBJECT_NAME_NOT_FOUND'); tree.move(norm(a), norm(b)); }
    else if (verb === 'del' || verb === 'rmdir') { if (!tree.m.has(norm(a))) throw fail('NT_STATUS_NO_SUCH_FILE'); tree.remove(norm(a)); }
    else throw new Error(`commande inattendue : ${cmd}`);
    return { stdout: '', stderr: '' };
  };
}
const smbConfig = { host: '127.0.0.1', share: 'data', username: 'bob', password: 'secret' };

test('smb : conformité', async (t) => {
  await conformance(t, openWith('smb', smbConfig, { deps: { execFile: fakeSmbclient(memfs(), []) } }));
});
test('smb : un nom capable d’injecter une commande n’atteint jamais smbclient', async () => {
  const calls = [];
  const h = await openOptions('smb', smbConfig, { deps: { execFile: fakeSmbclient(memfs(), calls) } });
  for (const name of ['x;!touch pwn', 'a"; del b; "', 'a;del b', 'dos:flux']) {
    await assert.rejects(put(h, name, 'x'), (e) => e.code === 'UNSUPPORTED', name);
    await assert.rejects(h.mkdir(name), (e) => e.code === 'UNSUPPORTED', name);
    await assert.rejects(h.listAll(name), (e) => e.code === 'UNSUPPORTED', name);
    await assert.rejects(h.remove(name), (e) => e.code === 'UNSUPPORTED', name);
  }
  assert.ok(calls.every((c) => !/touch|pwn|del b/.test(c.args.join(' '))));
  await h.close();
});
test('smb : identifiants refusés, binaire absent, partage invalide', async () => {
  const h = await openOptions('smb', { ...smbConfig, password: 'non' }, { deps: { execFile: fakeSmbclient(memfs(), []) } });
  await assert.rejects(h.listAll(''), (e) => e.code === 'AUTH');
  await h.close();
  const none = await openOptions('smb', smbConfig, { deps: { execFile: async () => { throw Object.assign(new Error('spawn'), { code: 'ENOENT' }); } } });
  await assert.rejects(none.listAll(''), (e) => e.code === 'UNSUPPORTED');
  await none.close();
  await assert.rejects(openOptions('smb', { ...smbConfig, share: 'a;b' }), (e) => e.code === 'NOT_CONFIGURED');
});
test('smb : lecture du format de listage', () => {
  const out = `  .                                   D        0  Thu Dec 17 18:07:00 2026
  ..                                  D        0  Thu Dec 17 18:07:00 2026
  Photos de vacances                  D        0  Sat Nov  7 09:05:12 2026
  rapport 2026.pdf                    A  1048576  Thu Dec 17 18:07:00 2026
  sans-attribut                                12  Thu Dec 17 18:07:00 2026

\t\t976762584 blocks of size 1024. 500000 blocks available`;
  assert.deepEqual(parseListing(out).map((e) => [e.name, e.type, e.size]), [['Photos de vacances', 'dir', null], ['rapport 2026.pdf', 'file', 1048576], ['sans-attribut', 'file', 12]]);
});
