import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolRuntime } from '../mcp/runtime.js';
import { createInstancesService } from '../instances/service.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { createStorageService } from './service.js';
import { createMemoryAccessRepo } from './access.js';

test('core_storage_list_files : fermé tant que le droit IA du stockage n’est pas ouvert', async () => {
  const integrations = {
    options: async () => [{ id: 'rapports', name: 'Rapports', driver: 'local-fs', enabled: true, isDefault: true }],
    facadeFor: () => ({ storage: { list: async () => [{ id: 'a.pdf', path: 'a.pdf', name: 'a.pdf', size: 1 }] } }),
  };
  const storage = createStorageService({ registry: new Map(), instances: {}, integrations, accessRepo: createMemoryAccessRepo(), log: {} });
  const rt = createToolRuntime({ registry: new Map(), service: {}, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 5000 }, log: { error() {} }, getIntegrations: () => integrations, getStorage: () => storage });
  const key = { type: 'api-key', name: 'k', modules: ['*'], readOnly: false };
  assert.equal((await rt.callTool(key, 'core_storage_list_files', {})).isError, true);
  assert.equal((await rt.callTool(key, 'core_storage_list_files', { instanceId: 'rapports' })).isError, true);
  await storage.setPolicy('system:rapports', { operator: 'none', ai: 'read' });
  assert.equal((await rt.callTool(key, 'core_storage_list_files', {})).value.length, 1);
  assert.equal((await rt.callTool({ ...key, role: 'operator' }, 'core_storage_list_files', {})).isError, true);
});

function instancesFor(hasFeature) {
  const manifest = {
    id: 'demo',
    instanceConfig: {
      featureGates: [{ field: 'protocol', values: ['sftp'], feature: 'integrations-pro' }],
      schema: [
        { key: 'protocol', type: 'select', options: ['ftp', 'sftp', 'smb'], target: true, required: true },
        { key: 'password', type: 'secret', encrypted: true },
      ],
    },
  };
  const state = { licensed: hasFeature };
  const license = { hasFeature: () => state.licensed, getStatus: () => ({ edition: 'community' }), canAddInstance: async () => ({ ok: true }) };
  const service = createInstancesService({
    instances: memoryRepos().instances, license,
    crypto: createCrypto({ masterKey: Buffer.alloc(32, 7).toString('hex'), masterKeyId: 'k1' }),
    registry: new Map([['demo', { status: 'loaded', manifest }]]),
  });
  return { service, state };
}

test('featureGates : création et changement de type réservés à la licence', async () => {
  const { service, state } = instancesFor(false);
  await assert.rejects(service.create('demo', { name: 'a', config: { protocol: 'sftp' } }), (e) => e.statusCode === 402 && e.license.feature === 'integrations-pro');
  const ftp = await service.create('demo', { name: 'b', config: { protocol: 'ftp' } });
  await assert.rejects(service.update(ftp.id, { config: { protocol: 'sftp' } }), (e) => e.statusCode === 402);
  state.licensed = true;
  const ok = await service.create('demo', { name: 'c', config: { protocol: 'sftp' } });
  state.licensed = false;
  // Licence expirée : l'instance existante reste utilisable et renommable.
  assert.equal((await service.update(ok.id, { name: 'c2' })).name, 'c2');
});

test('champ `target` : changer de protocole exige de ressaisir le secret', async () => {
  const { service } = instancesFor(true);
  const inst = await service.create('demo', { name: 'a', config: { protocol: 'smb', password: 'x' } });
  await assert.rejects(service.update(inst.id, { config: { protocol: 'ftp' } }), (e) => e.statusCode === 400 && e.details.some((d) => d.startsWith('password')));
  await service.update(inst.id, { config: { protocol: 'ftp', password: 'y' } });
});
