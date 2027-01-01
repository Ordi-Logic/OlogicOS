// Coffre-fort : chiffrement enveloppe, rotation de clé, droits, générateurs, cibles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ssh2 from 'ssh2';
import { createCrypto } from '../crypto/index.js';
import { open, seal } from './envelope.js';
import { createMemoryVaultRepo } from './repo.js';
import { rotateVaultKeys } from './rotate.js';
import { generatePassword, generateSshKeyPair } from './generators.js';
import { hostsOf, targetsAllowed, isTargetRule } from './targets.js';
import { slotErrors, applySlot } from './slots.js';
import { accessOf, createVaultService } from './vaultService.js';
import { base32Encode } from '../auth/totp.js';

const K1 = 'a'.repeat(64); const K2 = 'b'.repeat(64);
const crypto = createCrypto({ masterKey: K1 });
const SECRET = 'SENTINELLE-coffre-42';
const admin = { _id: 'u-admin', email: 'admin@t', role: 'admin' };
const op = { _id: 'u-op', email: 'op@t', role: 'operator', allowedModules: '*' };
const viewer = { _id: 'u-v', email: 'v@t', role: 'viewer' };

test('enveloppe : aller-retour, DEK et IV uniques, aucun clair stocké', () => {
  const a = seal(crypto, 'id1', 'username_password', { username: 'x', password: SECRET });
  const b = seal(crypto, 'id1', 'username_password', { username: 'x', password: SECRET });
  assert.deepEqual(open(crypto, 'id1', 'username_password', a), { username: 'x', password: SECRET });
  assert.notEqual(a.data.iv, b.data.iv);
  assert.notEqual(a.data.ct, b.data.ct);
  assert.ok(!JSON.stringify(a).includes(SECRET));
});

test('enveloppe : déplacée vers une autre entrée ou un autre type, ou altérée, elle ne s\'ouvre pas', () => {
  const a = seal(crypto, 'id1', 'username_password', { username: 'x', password: SECRET });
  const b = seal(crypto, 'id2', 'username_password', { username: 'x', password: 'autre' });
  assert.throws(() => open(crypto, 'id2', 'username_password', a));
  assert.throws(() => open(crypto, 'id1', 'secure_note', a));
  assert.throws(() => open(crypto, 'id1', 'username_password', { dek: a.dek, data: b.data }));
  assert.throws(() => open(crypto, 'id1', 'username_password', { ...a, data: { ...a.data, tag: b.data.tag } }));
});

test('rotation de la clé maître : seule la DEK change, idempotente, simulation sans écriture', async () => {
  const repo = createMemoryVaultRepo();
  const sealed = seal(crypto, 'id1', 'secure_note', { content: SECRET });
  await repo.insert({ id: 'id1', type: 'secure_note', label: 'n', encryptedPayload: sealed });
  const next = createCrypto({ masterKey: K2, masterKeyId: 'k2', oldKeys: `k1:${K1}` });
  assert.equal((await rotateVaultKeys({ repo, crypto: next, dryRun: true })).rotated, 1);
  assert.equal((await repo.findById('id1')).encryptedPayload.dek.v, 'k1');
  assert.equal((await rotateVaultKeys({ repo, crypto: next })).rotated, 1);
  const after = (await repo.findById('id1')).encryptedPayload;
  assert.equal(after.dek.v, 'k2');
  assert.deepEqual(after.data, sealed.data);
  assert.deepEqual(open(createCrypto({ masterKey: K2, masterKeyId: 'k2' }), 'id1', 'secure_note', after), { content: SECRET });
  assert.equal((await rotateVaultKeys({ repo, crypto: next })).upToDate, 1);
});

test('rotation de la clé maître : une entrée illisible est signalée, sans valeur de secret', async () => {
  const repo = createMemoryVaultRepo();
  await repo.insert({ id: 'x', type: 'secure_note', label: 'n', encryptedPayload: seal(crypto, 'autre', 'secure_note', { content: SECRET }) });
  const r = await rotateVaultKeys({ repo, crypto: createCrypto({ masterKey: K2, masterKeyId: 'k2', oldKeys: `k1:${K1}` }) });
  assert.equal(r.failed.length, 1);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('mot de passe : longueur, jeux demandés, bornes', () => {
  for (const length of [16, 32, 64]) {
    const p = generatePassword({ length });
    assert.equal(p.length, length);
    assert.match(p, /[a-z]/); assert.match(p, /[A-Z]/); assert.match(p, /\d/); assert.match(p, /[^A-Za-z0-9]/);
  }
  assert.match(generatePassword({ length: 20, charsets: ['digits'] }), /^\d{20}$/);
  for (const bad of [{ length: 15 }, { length: 65 }, { charsets: [] }, { charsets: ['emoji'] }]) assert.throws(() => generatePassword(bad), /VAULT_INVALID_GENERATOR/);
});

for (const algorithm of ['ed25519', 'rsa']) {
  test(`paire de clés ${algorithm} : lisible par ssh2, clé publique cohérente, signature valide`, async () => {
    const k = await generateSshKeyPair({ algorithm, comment: 'test@ologicos' });
    const priv = ssh2.utils.parseKey(k.privateKey);
    assert.ok(!(priv instanceof Error), priv.message);
    const pub = ssh2.utils.parseKey(k.publicKey);
    assert.ok(!(pub instanceof Error), pub.message);
    assert.deepEqual(priv.getPublicSSH(), pub.getPublicSSH());
    const data = Buffer.from('message');
    const algo = algorithm === 'rsa' ? 'sha256' : undefined;
    assert.equal(pub.verify(data, priv.sign(data, algo), algo), true);
    assert.ok(k.publicKey.endsWith(' test@ologicos'));
  });
}

test('cibles : hôtes, URL, CIDR, URI ; une liste vide ne permet rien', () => {
  const m = { targetUriKey: 'uri', instanceConfig: { schema: [{ key: 'host', type: 'string' }, { key: 'intentBaseUrl', type: 'url' }, { key: 'uri', type: 'secret' }, { key: 'port', type: 'number' }, { key: 'sshHostKeySha256', type: 'string' }] } };
  assert.deepEqual(hostsOf(m, { host: '10.0.0.5', intentBaseUrl: 'https://Evil.example:8443/x', port: 22, sshHostKeySha256: 'abc' }), ['10.0.0.5', 'evil.example']);
  assert.deepEqual(hostsOf(m, { uri: 'mongodb://u:p@db1:27017,db2/x' }), ['db1', 'db2']);
  assert.equal(targetsAllowed(['10.0.0.5'], ['10.0.0.0/24']), true);
  assert.equal(targetsAllowed(['10.0.1.5'], ['10.0.0.0/24']), false);
  assert.equal(targetsAllowed(['10.0.0.5', 'evil.example'], ['10.0.0.0/24']), false, 'tous les hôtes doivent être couverts');
  assert.equal(targetsAllowed(['sw1.lan'], ['SW1.lan']), true);
  assert.equal(targetsAllowed(['10.0.0.5'], []), false);
  assert.equal(targetsAllowed([], ['10.0.0.0/8']), false, 'cible indéterminable');
  assert.equal(isTargetRule('10.0.0.0/33'), false);
  assert.equal(isTargetRule('fd00::/64'), true);
  assert.equal(isTargetRule('a b'), false);
});

const manifest = {
  instanceConfig: {
    schema: [
      { key: 'host', type: 'string', required: true }, { key: 'username', type: 'string', required: true },
      { key: 'authType', type: 'select', options: ['password', 'privateKey'] },
      { key: 'password', type: 'secret', encrypted: true }, { key: 'privateKey', type: 'secret', encrypted: true },
    ],
    credentialSlots: [{ id: 'ssh', label: { fr: 'SSH', en: 'SSH' }, accepts: [
      { type: 'username_password', map: { username: 'username', password: 'password' }, set: { authType: 'password' } },
      { type: 'ssh_key', map: { username: 'username', privateKey: 'privateKey' }, set: { authType: 'privateKey' } },
    ] }],
  },
};

test('slots : application, champs du slot non fournis effacés, passphrase sans champ refusée', () => {
  const slot = manifest.instanceConfig.credentialSlots[0];
  assert.deepEqual(applySlot(manifest, slot, 'username_password', { username: 'a', password: SECRET }), { values: { username: 'a', password: SECRET, authType: 'password' }, clear: ['privateKey'] });
  assert.throws(() => applySlot(manifest, slot, 'ssh_key', { username: 'a', privateKey: 'k', passphrase: 'p' }), (e) => e.code === 'VAULT_INCOMPATIBLE' && e.vault.reason === 'passphrase');
  assert.throws(() => applySlot(manifest, slot, 'api_token', { token: 't' }), (e) => e.vault.reason === 'type');
  const snmp = { id: 's', accepts: [{ type: 'snmp_v3', map: { authKey: 'password' }, requires: { authProtocol: ['SHA'] } }] };
  assert.throws(() => applySlot(manifest, snmp, 'snmp_v3', { authProtocol: 'SHA512', authKey: 'x' }), (e) => e.vault.reason === 'authProtocol');
});

test('slots : un manifeste ne peut pas faire sortir une valeur sensible dans un champ public', () => {
  assert.deepEqual(slotErrors(manifest), []);
  const bad = structuredClone(manifest);
  bad.instanceConfig.credentialSlots[0].accepts[0].map.password = 'host';
  assert.ok(slotErrors(bad).some((e) => e.includes('doit être secret')));
  const set = structuredClone(manifest);
  set.instanceConfig.credentialSlots[0].accepts[0].set = { privateKey: 'x' };
  assert.ok(slotErrors(set).some((e) => e.includes('champ non secret')));
});

test('matrice des droits', () => {
  const e = (ac, ownerId = 'u-admin') => ({ ownerId, accessControl: { allowedRoles: ['admin'], allowBlindUseForOperators: false, allowedTargets: [], ...ac } });
  const pick = (u, entry) => { const { visible, canReveal, canUse, canEdit, canManageAccess } = accessOf(u, entry); return [visible, canReveal, canUse, canEdit, canManageAccess]; };
  assert.deepEqual(pick(admin, e({})), [true, true, true, true, true]);
  assert.deepEqual(pick(op, e({})), [false, false, false, false, false]);
  assert.deepEqual(pick(op, e({ allowBlindUseForOperators: true })), [true, false, true, false, false]);
  assert.deepEqual(pick(op, e({ allowedRoles: ['admin', 'operator'] })), [true, true, true, false, false]);
  assert.deepEqual(pick(op, e({}, 'u-op')), [true, true, true, true, false]);
  // Lecteur : ses seules entrées ; une entrée partagée restée à son nom se lit sans se modifier.
  assert.deepEqual(pick(viewer, e({ allowBlindUseForOperators: true, allowedRoles: ['admin', 'operator'] })), [false, false, false, false, false]);
  assert.deepEqual(pick(viewer, e({}, 'u-v')), [true, true, true, false, false]);
  assert.deepEqual(pick(viewer, { ...e({}, 'u-v'), visibility: 'private' }), [true, true, true, true, false]);
  // Entrée privée d'un autre : fermée à tous, administrateur compris. Sans propriétaire : administrateurs.
  for (const u of [admin, op, viewer]) assert.deepEqual(pick(u, { ...e({ allowedRoles: ['admin', 'operator'] }, 'u-autre'), visibility: 'private' }), [false, false, false, false, false]);
  assert.deepEqual(pick(admin, { ...e({}, null), visibility: 'private' }), [true, true, true, true, true]);
});

function setup(insts = []) {
  const repo = createMemoryVaultRepo();
  const rows = insts;
  const instances = {
    list: async () => rows,
    update: async (id, { set }) => { const r = rows.find((x) => x._id === id); for (const [k, v] of Object.entries(set)) { const [a, b] = k.split('.'); if (b) r[a][b] = v; else r[a] = v; } return r; },
  };
  const rotated = [];
  const svc = createVaultService({ repo, crypto, instances, registry: new Map([['demo', { manifest }]]), hooks: { rotated: (l) => rotated.push(...l) } });
  return { svc, repo, rows, rotated };
}
const UP = { type: 'username_password', label: 'Compte', secretPayload: { username: 'svc', password: SECRET } };

test('service : les vues publiques ne contiennent ni encryptedPayload ni valeur secrète', async () => {
  const { svc } = setup();
  const v = await svc.create(admin, UP);
  assert.equal(v.usernamePreview, 'svc');
  const all = JSON.stringify([v, await svc.list(admin)]);
  assert.ok(!all.includes(SECRET) && !all.includes('encryptedPayload') && !all.includes('ownerId'));
});

test('service : erreurs de validation sans valeur reçue', async () => {
  const { svc } = setup();
  await assert.rejects(svc.create(admin, { type: 'username_password', label: 'x', secretPayload: { username: 'a', password: SECRET, extra: SECRET } }),
    (e) => e.code === 'VAULT_INVALID' && !JSON.stringify(e.vault).includes(SECRET));
  await assert.rejects(svc.create(op, { ...UP, accessControl: { allowedRoles: ['operator'] } }), (e) => e.code === 'VAULT_FORBIDDEN');
});

test('service : une entrée invisible est un 404 ; le Blind-Use ne révèle pas', async () => {
  const { svc } = setup();
  const hidden = await svc.create(admin, UP);
  await assert.rejects(svc.reveal(op, hidden.id), (e) => e.statusCode === 404);
  await svc.update(admin, hidden.id, { accessControl: { allowBlindUseForOperators: true } });
  await assert.rejects(svc.reveal(op, hidden.id), (e) => e.statusCode === 403);
  assert.equal((await svc.list(op))[0].canReveal, false);
  assert.deepEqual(await svc.list(viewer), []);
});

test('service : rotation propagée aux instances liées (username public recopié), suppression bloquée', async () => {
  const rows = [
    { _id: 'i1', moduleId: 'demo', name: 'A', enabled: true, config: { username: 'svc' } },
    { _id: 'i2', moduleId: 'demo', name: 'B', enabled: false, config: { username: 'svc' } },
  ];
  const { svc, rotated } = setup(rows);
  const c = await svc.create(admin, UP);
  for (const r of rows) r.vaultBindings = { ssh: c.id };
  assert.equal((await svc.list(admin))[0].usageCount, 2);
  await svc.update(admin, c.id, { secretPayload: { username: 'svc2', password: 'nouveau' } });
  assert.deepEqual(rows.map((r) => r.config.username), ['svc2', 'svc2']);
  assert.equal(rotated.length, 2);
  for (const r of rows) assert.equal((await svc.resolveInstanceConfig(manifest, r, r.config)).password, 'nouveau');
  await assert.rejects(svc.remove(admin, c.id), (e) => e.code === 'CREDENTIAL_IN_USE' && e.vault.instances.length === 2);
  rows.splice(0);
  assert.deepEqual(await svc.remove(admin, c.id), { ok: true });
});

test('service : une rotation incompatible avec une instance liée est refusée sans rien écrire', async () => {
  const rows = [];
  const { svc, repo } = setup(rows);
  const c = await svc.create(admin, { type: 'ssh_key', label: 'clé', secretPayload: { username: 'a', privateKey: 'k1' } });
  rows.push({ _id: 'i1', moduleId: 'demo', name: 'A', enabled: true, config: {}, vaultBindings: { ssh: c.id } });
  const before = await repo.findById(c.id);
  await assert.rejects(svc.update(admin, c.id, { secretPayload: { username: 'a', privateKey: 'k2', passphrase: 'p' } }), (e) => e.code === 'VAULT_INCOMPATIBLE');
  assert.deepEqual(await repo.findById(c.id), before);
});

test('service : entrée disparue = VAULT_UNAVAILABLE, jamais de repli', async () => {
  const { svc } = setup();
  await assert.rejects(svc.resolveInstanceConfig(manifest, { vaultBindings: { ssh: 'inexistant' } }, { password: 'ancien' }), (e) => e.code === 'VAULT_UNAVAILABLE');
});

test('service : assertTargets borne le Blind-Use', async () => {
  const { svc, repo } = setup();
  const c = await svc.create(admin, { ...UP, accessControl: { allowBlindUseForOperators: true, allowedTargets: ['10.0.0.0/24'] } });
  const entries = [await repo.findById(c.id)];
  svc.assertTargets(op, manifest, { host: '10.0.0.9' }, entries);
  assert.throws(() => svc.assertTargets(op, manifest, { host: '6.6.6.6' }, entries), (e) => e.code === 'VAULT_TARGET_NOT_ALLOWED');
  svc.assertTargets(admin, manifest, { host: '6.6.6.6' }, entries);
});

test('visibilité : entrée privée invisible aux autres, partagée utilisable en Blind-Use, système toujours servi', async () => {
  const other = { _id: 'u-op2', role: 'operator', email: 'o2@x' };
  const rows = [{ _id: 'i1', moduleId: 'demo', name: 'A', enabled: true, config: { username: 'svc' } }];
  const { svc } = setup(rows);
  const mine = await svc.create(op, UP);
  assert.equal(mine.visibility, 'private');
  assert.equal((await svc.list(other)).length, 0);
  await assert.rejects(svc.reveal(other, mine.id), (e) => e.statusCode === 404);
  // L'administrateur non plus : ni liste, ni révélation, ni TOTP, ni modification, ni suppression, ni liaison.
  assert.equal((await svc.list(admin)).length, 0);
  for (const attempt of [() => svc.reveal(admin, mine.id), () => svc.totpCode(admin, mine.id), () => svc.update(admin, mine.id, { visibility: 'shared' }),
    () => svc.remove(admin, mine.id), () => svc.resolveBindings(manifest, { ssh: mine.id }, { user: admin })]) {
    await assert.rejects(attempt(), (e) => e.statusCode === 404);
  }
  // Instance (partagée) liée à l'entrée privée : le système ouvre toujours le secret.
  rows[0].vaultBindings = { ssh: mine.id };
  assert.equal((await svc.resolveInstanceConfig(manifest, rows[0], rows[0].config)).password, SECRET);
  // L'autre opérateur ne peut pas la lier lui-même ni changer sa visibilité.
  await assert.rejects(svc.resolveBindings(manifest, { ssh: mine.id }, { user: other }), (e) => e.statusCode === 404);
  // Partage par le propriétaire : visible, utilisable, jamais révélable.
  const shared = await svc.update(op, mine.id, { visibility: 'shared' });
  assert.equal(shared.visibility, 'shared');
  const seen = (await svc.list(other))[0];
  assert.deepEqual([seen.canUse, seen.canReveal, seen.canEdit, seen.canShare], [true, false, false, false]);
  await assert.rejects(svc.update(other, mine.id, { visibility: 'private' }), (e) => e.statusCode === 403);
  await assert.rejects(svc.reveal(other, mine.id), (e) => e.statusCode === 403);
  assert.ok(!JSON.stringify(seen).includes(SECRET));
});

const service = () => createVaultService({ repo: createMemoryVaultRepo(), crypto, instances: { list: async () => [] }, registry: new Map() });
const TOTP_SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('TOTP : clé normalisée, code en Blind-Use sans la clé, clé invalide refusée', async () => {
  const vault = service();
  const spaced = `${TOTP_SECRET.toLowerCase().replace(/(.{4})/g, '$1 ')}`;
  const e = await vault.create(admin, { type: 'totp', label: 'GitHub', secretPayload: { totpSecret: spaced, account: 'me@t', totpDigits: '8' }, accessControl: { allowBlindUseForOperators: true } });
  assert.equal(e.hasTotp, true);
  assert.equal(e.usernamePreview, 'me@t');
  assert.deepEqual(await vault.totpCode(op, e.id, 59_000), { code: '94287082', period: 30, remaining: 1 });
  await assert.rejects(vault.reveal(op, e.id), /VAULT_FORBIDDEN/);
  assert.equal((await vault.reveal(admin, e.id)).secretPayload.totpSecret, TOTP_SECRET);
  await assert.rejects(vault.totpCode(viewer, e.id), /CREDENTIAL_NOT_FOUND/);
  for (const totpSecret of ['court', 'A'.repeat(15), `${TOTP_SECRET}0`]) {
    await assert.rejects(vault.create(admin, { type: 'totp', label: 'x', secretPayload: { totpSecret } }), /VAULT_INVALID/);
  }
});

test('TOTP facultatif : ajouté sans le mot de passe, conservé à la rotation, retiré par null', async () => {
  const vault = service();
  const e = await vault.create(admin, { type: 'username_password', label: 'c', secretPayload: { username: 'u', password: 'p1' } });
  assert.equal(e.hasTotp, false);
  await assert.rejects(vault.totpCode(admin, e.id), /VAULT_NO_TOTP/);
  assert.equal((await vault.update(admin, e.id, { totp: { totpSecret: TOTP_SECRET } })).hasTotp, true);
  await vault.update(admin, e.id, { secretPayload: { username: 'u', password: 'p2' } });
  assert.deepEqual((await vault.reveal(admin, e.id)).secretPayload, { username: 'u', password: 'p2', totpSecret: TOTP_SECRET });
  assert.equal((await vault.totpCode(admin, e.id, 59_000)).code, '287082');
  assert.equal((await vault.update(admin, e.id, { totp: null })).hasTotp, false);
  assert.deepEqual((await vault.reveal(admin, e.id)).secretPayload, { username: 'u', password: 'p2' });
  const note = await vault.create(admin, { type: 'secure_note', label: 'n', secretPayload: { content: 'c' } });
  await assert.rejects(vault.update(admin, note.id, { totp: { totpSecret: TOTP_SECRET } }), /VAULT_INVALID/);
});

test('rotation : si une instance liée ne peut pas être mise à jour, le coffre et les autres instances restent tels quels', async () => {
  const bound = (id) => ({ _id: id, moduleId: 'demo', config: { host: 'h', username: 'ancien', authType: 'password' }, vaultBindings: {} });
  const rows = [bound('i1'), bound('i2'), bound('i3')];
  const { svc, repo, rotated } = setup(rows);
  const v = await svc.create(admin, { type: 'username_password', label: 'Compte', secretPayload: { username: 'ancien', password: SECRET } });
  for (const r of rows) r.vaultBindings = { ssh: v.id };
  const before = await repo.findById(v.id);
  const snapshot = structuredClone(rows.map((r) => r.config));
  // La deuxième instance échoue après que la première a été modifiée.
  const apply = (r, { set, unset = {} }) => {
    for (const [k, val] of Object.entries(set)) { const [a, b] = k.split('.'); if (b) r[a][b] = val; else r[a] = val; }
    for (const k of Object.keys(unset)) { const [a, b] = k.split('.'); if (b) delete r[a][b]; else delete r[a]; }
  };
  let calls = 0;
  const failing = createVaultService({ repo, crypto, registry: new Map([['demo', { manifest }]]), hooks: { rotated: (l) => rotated.push(...l) }, log: { error() {}, warn() {} },
    instances: { list: async () => rows, update: async (id, change) => { if (++calls === 2) throw new Error('base indisponible'); apply(rows.find((x) => x._id === id), change); } } });
  await assert.rejects(failing.update(admin, v.id, { label: 'Renommé', secretPayload: { username: 'nouveau', password: 'autre-secret' } }), /base indisponible/);
  const after = await repo.findById(v.id);
  assert.deepEqual([after.encryptedPayload, after.usernamePreview, after.label], [before.encryptedPayload, before.usernamePreview, before.label]);
  assert.deepEqual(rows.map((r) => r.config), snapshot);
  assert.equal(rotated.length, 0, 'aucune propagation d\'une rotation annulée');
});
