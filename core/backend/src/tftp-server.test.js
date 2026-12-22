// Module tftp-server : protocole, chemins, configuration, aide DHCP, modèles et runtime réel (écoute UDP du cœur + stockage) face à un client TFTP minimal.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { createListenerManager } from './listeners/index.js';
import { createStorageService } from './storage/service.js';
import { createMemoryAccessRepo } from './storage/access.js';
import { createScopedDb } from './module-loader/scoped-db.js';
import { createRuntime } from '../../../modules-pro/tftp-server/backend/runtime.js';
import { readConfig, serverAddressOf } from '../../../modules-pro/tftp-server/backend/config.js';
import { resolveRequestPath } from '../../../modules-pro/tftp-server/backend/tftp/vfs.js';
import { parseRequest, negotiate, toNetascii, fromNetascii, OP, errorPacket, ackPacket, oackPacket, dataPacket } from '../../../modules-pro/tftp-server/backend/tftp/protocol.js';
import { dhcpHints } from '../../../modules-pro/tftp-server/backend/dhcp.js';
import { TEMPLATES, templateById, download } from '../../../modules-pro/tftp-server/backend/templates/index.js';

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

// --- protocole ------------------------------------------------------------------------------------------------------
const rrq = (name, mode = 'octet', opts = {}, op = 1) => Buffer.concat([Buffer.from([0, op]), Buffer.from(`${name}\0${mode}\0`), ...Object.entries(opts).map(([k, v]) => Buffer.from(`${k}\0${v}\0`))]);

test('protocole : RRQ/WRQ valides, options insensibles à la casse, paquets malformés ignorés', () => {
  const r = parseRequest(rrq('boot/x.0', 'OCTET', { BlkSize: '1024', tsize: '0' }));
  assert.equal(r.op, OP.RRQ); assert.equal(r.filename, 'boot/x.0'); assert.equal(r.mode, 'octet'); assert.equal(r.options.get('blksize'), '1024');
  assert.equal(parseRequest(rrq('f', 'octet', {}, 2)).op, OP.WRQ);
  assert.equal(parseRequest(Buffer.from([0, 1, 0x61])), null);               // pas de terminateur
  assert.equal(parseRequest(rrq('', 'octet')), null);                        // nom vide
  assert.equal(parseRequest(Buffer.from([0, 3, 0, 1, 1, 2])), null);         // DATA sur le port d'écoute
  assert.equal(parseRequest(Buffer.concat([rrq('f', 'octet', { blksize: '8' }), Buffer.from('blksize\0 9\0')])), null); // option en double
  assert.equal(parseRequest(Buffer.alloc(3000, 1)), null);
});

test('protocole : négociation bornée par la configuration, options inconnues ignorées, tsize', () => {
  const lim = { maxBlksize: 1468, maxWindowsize: 4, timeoutSec: 3 };
  const req = parseRequest(rrq('f', 'octet', { blksize: '60000', windowsize: '32', timeout: '2', tsize: '0', foo: 'bar' }));
  const n = negotiate(req, lim, { fileSize: 1234 });
  assert.deepEqual(n.accepted, { blksize: '1468', timeout: '2', windowsize: '4', tsize: '1234' });
  assert.equal(n.params.blksize, 1468);
  assert.deepEqual(negotiate(parseRequest(rrq('f')), lim).accepted, {});                       // sans option : pas d'OACK
  assert.deepEqual(negotiate(parseRequest(rrq('f', 'octet', { blksize: '4' })), lim).accepted, {}); // valeur invalide : ignorée
  assert.equal(negotiate(parseRequest(rrq('f', 'octet', { tsize: '99' }, 2)), lim).params.tsize, 99);
});

test('protocole : netascii aller-retour (LF, CR, blocs coupés entre CR et LF)', () => {
  const src = Buffer.from('a\nb\rc\r\nd');
  const wire = toNetascii(src);
  assert.equal(wire.toString('latin1'), 'a\r\nb\r\0c\r\0\r\nd');
  const st = { cr: false };
  const back = Buffer.concat([fromNetascii(wire.subarray(0, 4), st), fromNetascii(wire.subarray(4), st)]); // coupure après « \r »
  assert.equal(back.toString(), src.toString());
});

test('chemins : racine, antislash PXE, refus de .. / octet nul / ~ / trop long', () => {
  assert.equal(resolveRequestPath('pxelinux.cfg/default'), 'pxelinux.cfg/default');
  assert.equal(resolveRequestPath('\\boot\\x86\\pxe.0'), 'boot/x86/pxe.0');
  assert.equal(resolveRequestPath('/boot//./a'), 'boot/a');
  assert.equal(resolveRequestPath('a', 'tftp/root'), 'tftp/root/a');
  for (const bad of ['../etc/passwd', 'a/../../b', '..\\..\\x', 'a\0b', '~root/x', '', '/', 'x'.repeat(300), 'a/..', 42]) assert.equal(resolveRequestPath(bad, 'r'), null, String(bad));
});

test('configuration : valeurs par défaut sûres, erreurs génériques, adresse annoncée', () => {
  const ok = readConfig({ source: 'file-manager:abc', port: 69 });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.cfg.readOnly, true); assert.equal(ok.cfg.maxWindowsize, 1); assert.equal(ok.cfg.bindAddress, '0.0.0.0');
  assert.deepEqual(readConfig({}).errors, ['SOURCE']);
  assert.deepEqual(readConfig({ source: 'file-manager:abc', rootPath: '../x', bindAddress: 'nope', ipAllow: 'zzz', httpBaseUrl: 'ftp://x', publicHost: 'bad host' }).errors.sort(), ['BIND_ADDRESS', 'HTTP_BASE_URL', 'IP', 'PUBLIC_HOST', 'ROOT_PATH']);
  assert.equal(readConfig({ source: 'file-manager:abc', httpBaseUrl: 'http://10.0.0.5:8080/boot/' }).cfg.httpBaseUrl, 'http://10.0.0.5:8080/boot');
  assert.equal(serverAddressOf({ publicHost: '', bindAddress: '0.0.0.0' }), null);
  assert.equal(serverAddressOf({ publicHost: '', bindAddress: '10.0.0.9' }), '10.0.0.9');
  assert.equal(serverAddressOf({ publicHost: '10.1.1.1', bindAddress: '10.0.0.9' }), '10.1.1.1');
});

// --- aide DHCP --------------------------------------------------------------------------------------------------------------
test('DHCP : fichiers par architecture, chargement en chaîne iPXE, extraits copiables', () => {
  const h = dhcpHints({ serverIp: '192.168.1.10', templateId: 'ipxe' });
  assert.deepEqual(h.bootfiles, { bios: 'undionly.kpxe', uefi64: 'ipxe.efi', arm64: 'ipxe-arm64.efi', ipxeScript: 'autoexec.ipxe' });
  assert.match(h.snippets.isc, /next-server 192\.168\.1\.10;/);
  assert.match(h.snippets.isc, /user-class = "iPXE"[^}]*autoexec\.ipxe/s);
  assert.match(h.snippets.isc, /option arch = 00:07 or option arch = 00:09/);
  assert.match(h.snippets.dnsmasq, /dhcp-boot=tag:ipxe,autoexec\.ipxe,,192\.168\.1\.10/);
  assert.match(h.snippets.dnsmasq, /dhcp-boot=tag:efi64,tag:!ipxe,ipxe\.efi,,192\.168\.1\.10/);
  assert.match(h.snippets.windows, /Option 066.*192\.168\.1\.10/);
  assert.deepEqual(h.firewall, { udp: [69], ephemeral: true });
  assert.equal(h.options.find((o) => o.code === 66).value, '192.168.1.10');
  const n = dhcpHints({ serverIp: null, templateId: 'netbootxyz' });
  assert.equal(n.serverIp, null); assert.match(n.snippets.isc, /<IP-DU-SERVEUR-TFTP>/); assert.doesNotMatch(n.snippets.isc, /iPXE/); // netboot.xyz embarque son script
  assert.equal(dhcpHints({ serverIp: '::1' }).ipv6Unsupported, true);
});

// --- runtime réel -----------------------------------------------------------------------------------------------------------
function fakeDb() {
  const cols = new Map();
  const make = () => {
    const rows = [];
    return {
      rows, createIndex: async () => 'ok',
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      find: () => { let r = [...rows]; const c = { sort(s) { const [[k, dir]] = Object.entries(s); r.sort((a, b) => (a[k] > b[k] ? 1 : -1) * dir); return c; }, limit(n) { r = r.slice(0, n); return c; }, toArray: async () => r.map((x) => structuredClone(x)) }; return c; },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); } };
}
const FM = { federation: { files: { protocolKey: 'transport', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess', serveAccessKey: 'serveAccess', shareAccessKey: 'shareAccess' } } };
const freeUdp = () => new Promise((r) => { const s = dgram.createSocket('udp4'); s.bind(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

async function setup({ files = {}, shareAccess = 'read', rest } = {}) {
  const registry = new Map([['file-manager', { moduleId: 'file-manager', status: 'loaded', manifest: FM }]]);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-tftp-'));
  for (const [p, content] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), content); }
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  const all = [{ id: 'src', name: 'Src', enabled: true, satelliteId: null, config: { transport: 'local', basePath: dir, shareAccess } }];
  const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: null }) };
  const storage = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
  const listeners = createListenerManager({ log: { warn() {} }, policy: { minPort: 1, denyPorts: [] } });
  const events = [];
  const ctx = {
    moduleId: 'tftp-server', logger: { warn() {}, debug() {} }, db: createScopedDb(fakeDb(), 'tftp-server'), storage, listeners: listeners.forModule('tftp-server'),
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) }, getInstanceAlertThreshold: async () => null, connectors: { rest },
  };
  const rt = createRuntime(); rt.init(ctx);
  cleanups.push(async () => { await rt.release('t1', { forget: true }); await listeners.closeAll(); });
  const instance = async (config = {}) => ({ id: 't1', name: 't1', satelliteId: null, config: { bindAddress: '127.0.0.1', port: await freeUdp(), source: 'file-manager:src', ...config } });
  return { rt, dir, events, instance, ctx };
}

/** Client TFTP minimal : lecture (RRQ) avec options, fenêtre et ACK ; retourne { data, oack, error, tid }. */
function tftpGet(port, name, { opts = {}, mode = 'octet', ackWindow = 1, noAck = false } = {}) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4'); const chunks = []; const res = { data: null, oack: null, error: null, tid: null, blocks: 0 };
    let expected = 1; let sinceAck = 0; let blksize = 512;
    const done = () => { clearTimeout(timer); s.close(); res.data = Buffer.concat(chunks); resolve(res); };
    const timer = setTimeout(() => { res.timeout = true; done(); }, 4000);
    s.on('message', (m, ri) => {
      res.tid ??= ri.port;
      const op = m.readUInt16BE(0);
      if (op === OP.ERROR) { res.error = { code: m.readUInt16BE(2), msg: m.toString('ascii', 4, m.length - 1) }; return done(); }
      if (op === OP.OACK) {
        res.oack = Object.fromEntries(m.toString('latin1', 2).split('\0').reduce((a, v, i, arr) => (i % 2 === 0 && v ? [...a, [v, arr[i + 1]]] : a), []));
        if (res.oack.blksize) blksize = Number(res.oack.blksize);
        return s.send(ackPacket(0), ri.port, '127.0.0.1');
      }
      if (op === OP.DATA) {
        const b = m.readUInt16BE(2);
        if (b !== (expected & 0xffff)) return undefined;
        chunks.push(m.subarray(4)); res.blocks++; expected++; sinceAck++;
        const last = m.length - 4 < blksize;
        if (!noAck && (last || sinceAck >= ackWindow)) { s.send(ackPacket(b), ri.port, '127.0.0.1'); sinceAck = 0; }
        if (last) setTimeout(done, 30);
      }
      return undefined;
    });
    s.send(rrq(name, mode, opts), port, '127.0.0.1');
  });
}

function tftpPut(port, name, content, { opts = {} } = {}) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4'); const res = { error: null, ok: false };
    let blksize = 512; let next = 1; let tid = null; let sending = false;
    const timer = setTimeout(() => { res.timeout = true; s.close(); resolve(res); }, 4000);
    const fin = () => { clearTimeout(timer); s.close(); resolve(res); };
    const sendBlock = () => { const part = content.subarray((next - 1) * blksize, next * blksize); s.send(dataPacket(next, part), tid, '127.0.0.1'); return part.length < blksize; };
    let lastShort = false;
    s.on('message', (m, ri) => {
      tid ??= ri.port;
      const op = m.readUInt16BE(0);
      if (op === OP.ERROR) { res.error = m.readUInt16BE(2); return fin(); }
      if (op === OP.OACK) { const o = m.toString('latin1', 2).split('\0'); const i = o.indexOf('blksize'); if (i >= 0) blksize = Number(o[i + 1]); }
      if (op === OP.ACK || op === OP.OACK) {
        const a = op === OP.ACK ? m.readUInt16BE(2) : 0;
        if (sending && lastShort && a === next - 1) { res.ok = true; return fin(); }
        if (a === next - 1 || (op === OP.OACK && next === 1)) { sending = true; lastShort = sendBlock(); next++; }
      }
      return undefined;
    });
    s.send(rrq(name, 'octet', opts, 2), port, '127.0.0.1');
  });
}

test('runtime : lecture RRQ (sans option, blksize/tsize, fenêtre, multiple exact, sous-dossier, antislash)', async () => {
  const big = randomBytes(70_000); const exact = randomBytes(1024);
  const { rt, instance } = await setup({ files: { 'boot.bin': big, 'exact.bin': exact, 'empty.bin': '', 'sub/dir/f.txt': 'hello', 'pxelinux.cfg/default': 'DEFAULT x' } });
  const inst = await instance({ maxWindowsize: 8 });
  const st = await rt.apply(inst);
  assert.equal(st.listen.udp.listening, true);
  const port = inst.config.port;

  const a = await tftpGet(port, 'boot.bin');
  assert.equal(a.error, null); assert.equal(a.oack, null); assert.ok(a.data.equals(big)); assert.notEqual(a.tid, port);          // réponse depuis un autre port (TID)
  const b = await tftpGet(port, 'boot.bin', { opts: { blksize: '1400', tsize: '0' } });
  assert.deepEqual(b.oack, { blksize: '1400', tsize: '70000' }); assert.ok(b.data.equals(big));
  const w = await tftpGet(port, 'boot.bin', { opts: { blksize: '512', windowsize: '4' }, ackWindow: 4 });
  assert.equal(w.oack.windowsize, '4'); assert.ok(w.data.equals(big));
  const e = await tftpGet(port, 'exact.bin', { opts: { blksize: '512' } });
  assert.ok(e.data.equals(exact)); assert.equal(e.blocks, 3);                                                                     // 2 blocs pleins + bloc vide final
  assert.equal((await tftpGet(port, 'empty.bin')).data.length, 0);
  assert.equal((await tftpGet(port, 'sub/dir/f.txt')).data.toString(), 'hello');
  assert.equal((await tftpGet(port, '\\sub\\dir\\f.txt')).data.toString(), 'hello');
  assert.equal((await tftpGet(port, '/pxelinux.cfg/default')).data.toString(), 'DEFAULT x');
  assert.equal((await tftpGet(port, 'sub/dir/f.txt', { mode: 'netascii' })).data.toString(), 'hello');
  const logs = await rt.logs('t1', { limit: 50 });
  assert.ok(logs.every((l) => l.ok) && logs.length >= 9);
});

test('runtime : introuvable, dossier, traversée, mode illégal, écriture refusée en lecture seule — erreurs génériques', async () => {
  const { rt, instance, dir } = await setup({ files: { 'ok.txt': 'x', 'd/f': 'y' } });
  await fs.writeFile(path.join(path.dirname(dir), 'olo-secret.txt'), 'secret'); cleanups.push(() => fs.rm(path.join(path.dirname(dir), 'olo-secret.txt'), { force: true }));
  const inst = await instance();
  await rt.apply(inst);
  const port = inst.config.port;
  assert.equal((await tftpGet(port, 'nope.bin')).error.code, 1);
  assert.equal((await tftpGet(port, 'd')).error.code, 1);                       // un dossier n'est pas un fichier
  for (const p of ['../olo-secret.txt', '..\\olo-secret.txt', 'd/../../olo-secret.txt', '%2e%2e/x']) { const r = await tftpGet(port, p); assert.ok(r.error, p); assert.notEqual(r.error.code, 0); assert.equal(r.data.length, 0); }
  assert.equal((await tftpGet(port, '../olo-secret.txt')).error.code, 2);       // accès refusé, sans rien révéler du chemin
  const m = await tftpGet(port, 'ok.txt', { mode: 'mail' });
  assert.equal(m.error.code, 4);
  const w = await tftpPut(port, 'new.txt', Buffer.from('data'));
  assert.equal(w.error, 2);
  await assert.rejects(fs.stat(path.join(dir, 'new.txt')));
  const logs = await rt.logs('t1', { limit: 50 });
  assert.ok(logs.some((l) => l.code === 'NOT_FOUND') && logs.some((l) => l.code === 'PATH') && logs.some((l) => l.code === 'READ_ONLY'));
  for (const l of logs) assert.doesNotMatch(JSON.stringify(l), /olo-tftp-/);   // jamais de chemin réel
});

test('runtime : écriture seulement si autorisée par la config ET la source, création sans écrasement, plafond de taille', async () => {
  const { rt, instance, dir } = await setup({ shareAccess: 'write', files: { 'exists.txt': 'old' } });
  const inst = await instance({ readOnly: false, maxFileMb: 1 });
  await rt.apply(inst);
  const port = inst.config.port;
  const content = randomBytes(2000);
  const ok = await tftpPut(port, 'up.bin', content, { opts: { blksize: '512' } });
  assert.equal(ok.ok, true);
  assert.ok((await fs.readFile(path.join(dir, 'up.bin'))).equals(content));
  assert.equal((await tftpPut(port, 'exists.txt', Buffer.from('new'))).error, 6);
  assert.equal(await fs.readFile(path.join(dir, 'exists.txt'), 'utf8'), 'old');
  assert.equal((await tftpPut(port, 'big.bin', Buffer.alloc(10), { opts: { tsize: String(5 * 1024 * 1024) } })).error, 3);
  assert.equal((await tftpPut(port, '../evil', Buffer.from('x'))).error, 2);
  // source en lecture seule malgré readOnly=false : refusé et signalé
  const ro = await setup({ shareAccess: 'read' });
  const inst2 = await ro.instance({ readOnly: false });
  const st2 = await ro.rt.apply(inst2);
  assert.equal((await tftpPut(inst2.config.port, 'x', Buffer.from('x'))).error, 2);
  assert.ok((await ro.rt.health(st2, { force: true })).issues.includes('SOURCE_READ_ONLY'));
});

test('runtime : restrictions d\'adresses (refus silencieux), racine facultative, plafond de sessions', async () => {
  const { rt, instance } = await setup({ files: { 'root/a.txt': 'in-root', 'b.txt': 'outside' } });
  const denied = await instance({ ipDeny: '127.0.0.1' });
  await rt.apply(denied);
  const r = await tftpGet(denied.config.port, 'b.txt', { opts: {} }); // aucune réponse du tout
  assert.equal(r.timeout, true); assert.equal(r.tid, null);
  const rooted = await instance({ rootPath: 'root', ipAllow: '127.0.0.0/8' });
  await rt.apply(rooted);
  assert.equal((await tftpGet(rooted.config.port, 'a.txt')).data.toString(), 'in-root');
  assert.equal((await tftpGet(rooted.config.port, 'b.txt')).error.code, 1);
  assert.equal(rt.get('t1').stats.current().denied >= 1, true);
});

test('runtime : statut, santé (source injoignable), reconfiguration du port, arrêt', async () => {
  const { rt, instance, events } = await setup({ files: { 'a': '1' } });
  const inst = await instance();
  let st = await rt.apply(inst);
  let h = await rt.health(st, { force: true });
  assert.equal(h.status, 'ok');
  const s = rt.status(st);
  assert.equal(s.listening, true); assert.equal(s.readOnly, true); assert.equal(s.serverIp, '127.0.0.1');
  const bad = { ...inst, config: { ...inst.config, source: 'file-manager:missing' } };
  st = await rt.apply(bad);
  h = await rt.health(st, { force: true });
  assert.equal(h.status, 'degraded'); assert.ok(h.issues.some((i) => i.startsWith('SOURCE_')));
  await rt.sync(bad);
  assert.ok(events.some((e) => e.type === 'tftp-server.source_unreachable'));
  const newPort = await freeUdp();
  st = await rt.apply({ ...inst, config: { ...inst.config, port: newPort } });
  assert.equal(rt.status(st).port, newPort); assert.equal(rt.status(st).listening, true);
  assert.equal((await tftpGet(newPort, 'a')).data.toString(), '1');
  assert.deepEqual((await rt.apply({ ...inst, config: { ...inst.config, source: '' } })).errors, ['SOURCE']);
  assert.equal(rt.status(rt.get('t1')).listening, false);
  await rt.release('t1');
  assert.equal((await tftpGet(newPort, 'a')).timeout, true);
});

test('runtime : port UDP déjà pris par un autre = résultat « bind_failed », pas d\'exception', async () => {
  const blocker = dgram.createSocket('udp4'); await new Promise((r) => blocker.bind(0, '127.0.0.1', r)); cleanups.push(async () => { try { blocker.close(); } catch { /* déjà fermé */ } });
  const { rt, instance, events } = await setup();
  const inst = await instance({ port: blocker.address().port });
  const st = await rt.apply(inst);
  assert.equal(rt.status(st).listening, false);
  await rt.sync(inst);
  assert.ok(events.some((e) => e.type === 'tftp-server.bind_failed'));
});

// --- modèles ------------------------------------------------------------------------------------------------------------------
const fakeRest = (map) => ({ request: async ({ url }) => { const hit = map[url]; if (!hit) return { status: 404, ok: false, headers: {}, body: Buffer.alloc(0) }; if (hit.redirect) return { status: 302, ok: false, headers: { location: hit.redirect }, body: Buffer.alloc(0) }; return { status: 200, ok: true, headers: {}, body: hit }; } });

test('modèles : catalogue cohérent (HTTPS, hôtes autorisés, chemins sûrs, fichiers de boot connus)', () => {
  assert.deepEqual(TEMPLATES.map((t) => t.id), ['netbootxyz', 'ipxe', 'pxelinux', 'grub', 'winpe']);
  for (const t of TEMPLATES) {
    for (const d of t.downloads) { const u = new URL(d.url); assert.equal(u.protocol, 'https:'); assert.ok(d.hosts.includes(u.hostname)); assert.equal(resolveRequestPath(d.path), d.path); }
    for (const g of t.generated) { assert.equal(resolveRequestPath(g.path), g.path); assert.ok(g.render({ serverIp: '10.0.0.2', httpBase: 'http://10.0.0.2:8080' }).length > 20); }
    assert.ok(t.boot.bios || t.boot.uefi64);
  }
  assert.match(templateById('ipxe').generated[0].render({ serverIp: '10.0.0.2', httpBase: 'http://10.0.0.2:8080' }), /chain http:\/\/10\.0\.0\.2:8080\/menu\.ipxe/);
  assert.doesNotMatch(templateById('ipxe').generated[0].render({ serverIp: '10.0.0.2', httpBase: '' }), /menu\.ipxe/);
});

test('modèles : déploiement (téléchargements, fichiers générés, sans écrasement, hash attendu), tout est servi ensuite en TFTP', async () => {
  const t = templateById('ipxe');
  const bin = { 'https://boot.ipxe.org/undionly.kpxe': randomBytes(300), 'https://boot.ipxe.org/ipxe.efi': randomBytes(400), 'https://boot.ipxe.org/arm64-efi/ipxe.efi': randomBytes(500) };
  const { rt, instance, dir } = await setup({ shareAccess: 'write', rest: fakeRest(bin) });
  const inst = await instance({ rootPath: 'tftpboot', httpBaseUrl: 'http://10.0.0.2:8080' });
  const st = await rt.apply(inst);
  const r = await rt.deploy(st, 'ipxe');
  assert.deepEqual(r.files.map((f) => f.status), ['written', 'written', 'written', 'written']);
  assert.equal(r.files[0].sha256, createHash('sha256').update(bin['https://boot.ipxe.org/undionly.kpxe']).digest('hex'));
  assert.ok((await fs.readFile(path.join(dir, 'tftpboot/undionly.kpxe'))).equals(bin['https://boot.ipxe.org/undionly.kpxe']));
  assert.match(await fs.readFile(path.join(dir, 'tftpboot/autoexec.ipxe'), 'utf8'), /menu\.ipxe/);
  assert.deepEqual((await rt.deploy(st, 'ipxe')).files.map((f) => f.status), ['exists', 'exists', 'exists', 'exists']);      // pas d'écrasement par défaut
  const over = await rt.deploy(st, 'ipxe', { overwrite: true, expected: { 'ipxe.efi': '0'.repeat(64) } });
  assert.equal(over.files.find((f) => f.path === 'ipxe.efi').status, 'hash_mismatch');                                        // hash attendu différent : rien d'écrit
  assert.equal(over.files.find((f) => f.path === 'undionly.kpxe').status, 'written');
  assert.equal((await tftpGet(inst.config.port, 'autoexec.ipxe')).data.toString().startsWith('#!ipxe'), true);                 // servi depuis la racine configurée
  const pl = await rt.deploy(st, 'pxelinux');
  assert.deepEqual(pl.missing, ['pxelinux.0', 'ldlinux.c32', 'menu.c32', 'libutil.c32', 'libcom32.c32']);
  assert.equal(pl.files[0].path, 'pxelinux.cfg/default'); assert.equal(pl.files[0].status, 'written');
  await assert.rejects(rt.deploy(st, 'inconnu'), { code: 'NOT_FOUND' });
  assert.ok(t.boot.ipxeScript);
});

test('modèles : source en lecture seule → refus clair ; redirection vers un hôte non autorisé refusée', async () => {
  const { rt, instance } = await setup({ shareAccess: 'read', rest: fakeRest({}) });
  const st = await rt.apply(await instance());
  await assert.rejects(rt.deploy(st, 'netbootxyz'), { code: 'SOURCE_READ_ONLY' });
  const spec = { url: 'https://boot.ipxe.org/a', hosts: ['boot.ipxe.org'] };
  await assert.rejects(download(fakeRest({ [spec.url]: { redirect: 'https://evil.example/a' } }), spec), { code: 'HOST_NOT_ALLOWED' });
  await assert.rejects(download(fakeRest({ [spec.url]: { redirect: 'http://boot.ipxe.org/a' } }), spec), { code: 'HOST_NOT_ALLOWED' });  // rétrogradation HTTP
  await assert.rejects(download(fakeRest({}), spec), { code: 'DOWNLOAD_FAILED' });
  const ok = await download(fakeRest({ [spec.url]: { redirect: 'https://boot.ipxe.org/b' }, 'https://boot.ipxe.org/b': Buffer.from('bin') }), spec);
  assert.equal(ok.toString(), 'bin');
});
