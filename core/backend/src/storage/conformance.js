// Suite de conformité : les mêmes assertions, exécutées contre chaque pilote à travers l'interface standard.
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createStorageService } from './service.js';
import { createMemoryAccessRepo } from './access.js';

export const admin = { role: 'admin' };
export const text = async (h, p) => {
  const chunks = [];
  for await (const c of (await h.read(p)).stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};
export const put = (h, p, s, opts) => h.write(p, Readable.from([Buffer.from(s)]), { size: Buffer.byteLength(s), ...opts });
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code, code);

/** Service minimal dont l'unique source `test:1` est servie par `type` + `config`. */
export function serviceFor(type, config, { deps = {}, policy = { operatorAccess: 'none', aiAccess: 'none' } } = {}) {
  const registry = new Map([['test', { moduleId: 'test', status: 'loaded', manifest: { federation: { files: { protocolKey: 'protocol', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess' } } } }]]);
  const inst = { id: '1', name: 'Test', enabled: true, config: { protocol: type, ...policy } };
  const instances = { list: async () => [inst], getDecrypted: async () => ({ config: { ...inst.config, ...config } }) };
  return createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), deps, log: {} });
}

export async function conformance(t, open) {
  const h = await open();
  const step = (name, fn) => t.test(name, fn);
  try {
    await step('racine vide', async () => assert.deepEqual(await h.listAll(''), []));
    await step('écriture puis relecture', async () => {
      await put(h, 'a.txt', 'bonjour');
      assert.equal(await text(h, 'a.txt'), 'bonjour');
      const st = await h.stat('a.txt');
      assert.equal(st.type, 'file'); assert.equal(st.size, 7); assert.equal(st.name, 'a.txt');
    });
    await step('pas d’écrasement sans overwrite', async () => {
      await rejects(put(h, 'a.txt', 'autre'), 'EXISTS');
      assert.equal(await text(h, 'a.txt'), 'bonjour');
      await put(h, 'a.txt', 'remplacé', { overwrite: true });
      assert.equal(await text(h, 'a.txt'), 'remplacé');
    });
    await step('dossiers imbriqués', async () => {
      await h.mkdir('d'); await h.mkdir('d/e');
      await put(h, 'd/e/f.txt', 'profond');
      assert.deepEqual((await h.listAll('d')).map((e) => [e.name, e.type, e.path]), [['e', 'dir', 'd/e']]);
      assert.equal((await h.stat('d/e')).type, 'dir');
      await rejects(h.mkdir('d'), 'EXISTS');
    });
    await step('dossier vide visible', async () => {
      await h.mkdir('vide');
      assert.ok((await h.listAll('')).some((e) => e.name === 'vide' && e.type === 'dir'));
      assert.deepEqual(await h.listAll('vide'), []);
      await h.remove('vide');
      await rejects(h.stat('vide'), 'NOT_FOUND');
    });
    await step('noms accentués et espaces', async () => {
      await put(h, 'd/été à Québec.txt', 'érable');
      assert.equal(await text(h, 'd/été à Québec.txt'), 'érable');
      assert.ok((await h.listAll('d')).some((e) => e.name === 'été à Québec.txt'));
    });
    await step('fichier vide', async () => {
      await put(h, 'zero', ''); assert.equal(await text(h, 'zero'), ''); await h.remove('zero');
    });
    await step('renommage de fichier', async () => {
      await h.rename('a.txt', 'd/b.txt');
      await rejects(h.stat('a.txt'), 'NOT_FOUND');
      assert.equal(await text(h, 'd/b.txt'), 'remplacé');
    });
    await step('renommage sur une destination existante refusé', async () => {
      await put(h, 'c.txt', 'c');
      await rejects(h.rename('c.txt', 'd/b.txt'), 'EXISTS');
      assert.equal(await text(h, 'd/b.txt'), 'remplacé');
    });
    await step('renommage de dossier', async () => {
      await h.rename('d', 'g');
      assert.equal(await text(h, 'g/e/f.txt'), 'profond');
      await rejects(h.stat('d'), 'NOT_FOUND');
    });
    await step('recherche par nom', async () => {
      assert.deepEqual((await h.search('', 'QUÉBEC')).results.map((e) => e.path), ['g/été à Québec.txt']);
    });
    await step('suppression : dossier non vide exige recursive', async () => {
      await rejects(h.remove('g'), 'NOT_EMPTY');
      await h.remove('g', { recursive: true });
      await h.remove('c.txt');
      assert.deepEqual(await h.listAll(''), []);
    });
    await step('introuvable', async () => {
      await rejects(h.stat('nope'), 'NOT_FOUND');
      await rejects(h.remove('nope'), 'NOT_FOUND');
    });
    await step('traversée refusée', async () => {
      for (const p of ['../x', 'a/../../x', '..\\x', 'a\0b']) await rejects(h.stat(p), 'INVALID_INPUT');
      await rejects(put(h, '../evasion', 'x'), 'INVALID_INPUT');
    });
    await step('racine protégée', async () => {
      await rejects(h.remove('', { recursive: true }), 'INVALID_INPUT');
      await rejects(h.rename('', 'x'), 'INVALID_INPUT');
    });
    await step('annulation : rien sous le nom final', async () => {
      const ac = new AbortController();
      const body = new Readable({ read() {} });
      body.push(Buffer.alloc(1024));
      const p = h.write('annule.bin', body, { signal: ac.signal });
      setTimeout(() => ac.abort(), 150);
      await rejects(p, 'ABORTED');
      assert.deepEqual((await h.listAll('')).filter((e) => e.name === 'annule.bin'), []);
    });
  } finally { await h.close(); }
}
