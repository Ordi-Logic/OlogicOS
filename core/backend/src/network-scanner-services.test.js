import test from 'node:test';
import assert from 'node:assert/strict';
import { detectServices, createSemaphore, matches, SERVICE_SIGNATURES } from '../../../modules/network-scanner/backend/serviceFingerprinter.js';
import { deduplicateWithConfiguredInstances, ignoreKey } from '../../../modules/network-scanner/backend/dedup.js';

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
