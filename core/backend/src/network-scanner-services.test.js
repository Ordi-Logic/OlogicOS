import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createInstancesIndex, portsOf, targetsOfUri } from './module-loader/instances-index.js';
import { detectServices, createSemaphore, matches, SERVICE_SIGNATURES } from '../../../modules-homelab/network-scanner/backend/serviceFingerprinter.js';
import { deduplicateWithConfiguredInstances, ignoreKey } from '../../../modules-homelab/network-scanner/backend/dedup.js';

const mkCtx = ({ http = {}, tcp = {} } = {}) => ({
  connectors: {
    rest: { request: async ({ baseUrl, path }) => { const k = `${baseUrl}${path}`; if (!(k in http)) throw Object.assign(new Error('x'), { code: 'CONNECT' }); return { status: 200, headers: {}, body: http[k] }; } },
    net: { tcpProbe: async (ip, port) => (port in tcp ? { state: 'open', ...(tcp[port] ? { banner: tcp[port] } : {}) } : { state: 'closed' }) },
  },
});
const all = new Set(SERVICE_SIGNATURES.map((s) => s.targetModuleId).filter(Boolean));

test('détecte Proxmox, Jellyfin, MySQL, PostgreSQL et préremplit sans secret', async () => {
  const ctx = mkCtx({
    http: { 'https://10.0.0.5:8006/': '<html><title>pve - Proxmox Virtual Environment</title></html>', 'http://10.0.0.5:8096/System/Info/Public': '{"ServerName":"Salon","Version":"10.9.1","ProductName":"Jellyfin Server"}' },
    tcp: { 8006: '', 8096: '', 3306: '....\n8.0.36', 5432: 'S' },
  });
  const r = await detectServices('10.0.0.5', [{ port: 8006 }, { port: 8096 }, { port: 3306, banner: '....\n8.0.36' }, { port: 5432, banner: 'S' }], ctx, { installed: all, scanned: new Set([8006, 8096, 3306, 5432]) });
  const by = Object.fromEntries(r.map((s) => [s.targetModuleId, s]));
  assert.equal(by['proxmox-ve'].prefill.config.port, 8006);
  assert.equal(by.jellyfin.version, '10.9.1');
  assert.equal(by.jellyfin.suggestedName, 'Salon (10.0.0.5)');
  assert.equal(by['mysql-manager'].version, '8.0.36');
  assert.ok(by['postgres-manager']);
  assert.ok(!JSON.stringify(r).match(/password|token|secret/i));
});

test('module non installé : signature ignorée', async () => {
  const ctx = mkCtx({ tcp: { 3306: '....\n8.0.36' } });
  const r = await detectServices('10.0.0.5', [{ port: 3306, banner: '....\n8.0.36' }], ctx, { installed: new Set(['jellyfin']), scanned: new Set([3306]) });
  assert.deepEqual(r, []);
});

test('sémaphore : jamais plus de 25 sondes simultanées', async () => {
  const sem = createSemaphore(25); let cur = 0; let max = 0;
  await Promise.all(Array.from({ length: 100 }, () => sem.run(async () => { cur++; max = Math.max(max, cur); await new Promise((r) => setTimeout(r, 2)); cur--; })));
  assert.equal(max, 25);
});

test('matches : statut et bannière SSH', () => {
  assert.ok(matches(SERVICE_SIGNATURES.find((s) => s.id === 'ssh-netdev'), { banner: 'SSH-2.0-Cisco-1.25' }));
  assert.ok(!matches(SERVICE_SIGNATURES.find((s) => s.id === 'ssh-netdev'), { banner: 'SSH-2.0-OpenSSH_9.6' }));
});

test('dédup : managed (IP / FQDN), ignored, unmanaged', () => {
  const svc = (ip, port, m) => ({ ip, port, targetModuleId: m });
  const index = [
    { moduleId: 'proxmox-ve', instanceId: 'a', name: 'PVE-R730', host: '10.0.0.5', ports: [8006] },
    { moduleId: 'jellyfin', instanceId: 'b', name: 'Jelly', host: 'media.lan', ports: [8096] },
  ];
  const out = deduplicateWithConfiguredInstances(
    [svc('10.0.0.5', 8006, 'proxmox-ve'), svc('10.0.0.6', 8096, 'jellyfin'), svc('10.0.0.5', 8006, 'opnsense'), svc('10.0.0.7', 3306, 'mysql-manager')],
    index, new Set([ignoreKey(svc('10.0.0.7', 3306, 'mysql-manager'))]), new Map([['10.0.0.6', 'media.lan']]));
  assert.deepEqual(out.map((s) => s.status), ['managed', 'managed', 'unmanaged', 'ignored']);
  assert.equal(out[0].managedBy.name, 'PVE-R730');
});

test('imprimantes : IPP (631) → module printers + modèle ; JetDirect 9100 seul = confiance basse, jamais d\'envoi de données', async () => {
  const sent = [];
  const ipp = 'HTTP/1.1 200 OK\r\nContent-Type: application/ipp\r\nContent-Length: 90\r\n\r\n.......a.printer-make-and-model..HP LaserJet Pro M404dn.';
  const ctx = mkCtx({ tcp: { 631: ipp, 9100: '' } });
  const base = ctx.connectors.net.tcpProbe;
  ctx.connectors.net.tcpProbe = async (ip, port, o) => { if (o?.send !== undefined) sent.push({ port, send: o.send }); return base(ip, port, o); };
  const only = new Set(['printers']);
  const r = await detectServices('10.0.0.9', [{ port: 631 }, { port: 9100 }], ctx, { installed: only, scanned: new Set([631, 9100]) });
  assert.deepEqual(r.map((s) => [s.port, s.sigId, s.targetModuleId]), [[631, 'printer-ipp', 'printers']]); // JetDirect écarté : l'IPP a répondu
  assert.match(r[0].suggestedName, /^HP LaserJet Pro M404dn \(10\.0\.0\.9\)$/);
  assert.deepEqual(r[0].prefill.config, { host: '10.0.0.9', protocol: 'auto', ippPort: 631, ippPath: '/ipp/print' });
  // la sonde IPP est une requête HTTP + IPP Get-Printer-Attributes (opération 0x000B), lecture seule
  assert.equal(sent.length, 1); assert.equal(sent[0].port, 631);
  const req = Buffer.from(sent[0].send);
  assert.match(req.subarray(0, 40).toString('latin1'), /^POST \/ipp\/print HTTP\/1\.1/);
  const body = req.subarray(req.indexOf('\r\n\r\n') + 4);
  assert.deepEqual([...body.subarray(0, 4)], [1, 1, 0, 0x0b]);
  assert.equal(Number(/Content-Length: (\d+)/.exec(req.toString('latin1'))[1]), body.length);
  // JetDirect seul
  const raw = await detectServices('10.0.0.9', [{ port: 9100 }], mkCtx({ tcp: { 9100: '' } }), { installed: only, scanned: new Set([9100]) });
  assert.deepEqual(raw.map((s) => [s.sigId, s.confidence]), [['printer-jetdirect', 'low']]);
  assert.equal(sent.filter((x) => x.port === 9100).length, 0);
  // 9100 qui parle HTTP (node exporter) : pas une imprimante
  const ne = await detectServices('10.0.0.9', [{ port: 9100, banner: 'HTTP/1.1 200 OK' }], mkCtx({ tcp: { 9100: 'HTTP/1.1 200 OK' } }), { installed: only, scanned: new Set([9100]) });
  assert.deepEqual(ne, []);
  // un serveur web quelconque sur 631 n'est pas une imprimante
  const web = await detectServices('10.0.0.9', [{ port: 631 }], mkCtx({ tcp: { 631: 'HTTP/1.1 404 Not Found\r\nContent-Type: text/html\r\n\r\n' } }), { installed: only, scanned: new Set([631]) });
  assert.deepEqual(web, []);
  // module printers absent : signatures ignorées
  assert.deepEqual(await detectServices('10.0.0.9', [{ port: 631 }], ctx, { installed: new Set(['jellyfin']), scanned: new Set([631]) }), []);
});

test('index : URI secrète (targetUriKey) → hôtes/ports seulement, l\'instance Mongo existante est « managed »', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../../modules-pro/mongodb-manager/module.json', import.meta.url)));
  const uris = { a: 'mongodb://admin:p%40ss@192.168.40.146:27017/?authSource=admin', b: 'mongodb://u:x@10.0.0.1:27017,10.0.0.2:27018/db?replicaSet=rs0' };
  const idx = createInstancesIndex({
    registry: new Map([['mongodb-manager', { status: 'loaded', manifest }]]),
    listInstances: async () => Object.keys(uris).map((id) => ({ id, name: id, config: { connectionUri: '********' } })),
    getInstanceAny: async (id) => ({ config: { connectionUri: uris[id] } }),
  });
  const list = await idx.list();
  assert.deepEqual(list.map((i) => [i.instanceId, i.host, i.ports]), [['a', '192.168.40.146', [27017]], ['b', '10.0.0.1', [27017]], ['b', '10.0.0.2', [27018]]]);
  assert.doesNotMatch(JSON.stringify(list), /admin|p%40ss|authSource|mongodb:\/\//);
  const svc = (ip, port) => ({ ip, port, targetModuleId: 'mongodb-manager' });
  assert.deepEqual(deduplicateWithConfiguredInstances([svc('192.168.40.146', 27017), svc('10.0.0.2', 27018), svc('10.0.0.9', 27017)], list).map((s) => s.status), ['managed', 'managed', 'unmanaged']);
});

test('index : secret illisible → cible inconnue, pas d\'exception ; URI invalide → aucune cible', async () => {
  const idx = createInstancesIndex({
    registry: new Map([['m', { status: 'loaded', manifest: { targetUriKey: 'uri' } }]]),
    listInstances: async () => [{ id: 'a', name: 'a', config: {} }],
    getInstanceAny: async () => { throw new Error('decrypt'); },
  });
  assert.deepEqual((await idx.list()).map((i) => [i.host, i.ports]), [[null, []]]);
  assert.deepEqual(targetsOfUri('pas une uri'), []);
});

test('dédup : imprimante (ippPort) et contrôleur Cisco (web ≠ ports de gestion)', () => {
  assert.deepEqual(portsOf({ snmpPort: 161, ippPort: 631 }), [161, 631]);
  const index = [{ moduleId: 'cisco-mobility-express', instanceId: 'c', name: 'WLC', host: '10.0.0.3', ports: [22, 161] }];
  const [r] = deduplicateWithConfiguredInstances([{ ip: '10.0.0.3', port: 443, sigId: 'cisco-wlc', targetModuleId: 'cisco-mobility-express' }], index);
  assert.equal(r.status, 'managed');
});
