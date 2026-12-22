import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createCrypto } from './crypto/index.js';
import { createIntegrations } from './integrations/index.js';
import { createMemoryIntegrationsRepo } from './integrations/repo.js';
import { rotateIntegrationSecrets } from './integrations/rotate.js';
import { renderTemplate } from './integrations/drivers/webhook.js';
import { streamToBuffer } from './integrations/drivers/storage-common.js';
import { IntegrationError, toIntegrationError } from './integrations/errors.js';

const crypto = createCrypto({ masterKey: 'e'.repeat(64) });
function setup({ factories, callTool } = {}) {
  const calls = []; const events = [];
  const rest = { request: async (o) => { calls.push(o); return o.url?.includes('fail') ? { ok: false, status: 500 } : { ok: true, status: 204 }; } };
  const bus = { emit: (e) => events.push(e), onAny: () => () => {} };
  const repo = createMemoryIntegrationsRepo();
  const hub = createIntegrations({ repo, crypto, connectors: { rest }, toolRuntime: callTool ? { callTool: async (_p, n, a) => callTool(n, a) } : null, bus, log: { warn() {}, info() {} }, factories });
  return { hub, svc: hub.service, repo, calls, events };
}
const discord = (name = 'Alertes') => ({ name, driver: 'discord', config: { webhookUrl: 'https://discord.com/api/webhooks/1/SECRETTOKEN' } });

test('création : secrets chiffrés au repos (AAD), masqués en lecture, premier = défaut, slug unique', async () => {
  const { svc, repo } = setup();
  const a = await svc.create(discord('Google Drive — Rapports'));
  assert.equal(a.id, 'google-drive-rapports');
  assert.equal(a.isDefault, true);
  assert.equal(a.config.webhookUrl, '********');
  const raw = repo._all[0];
  assert.ok(!JSON.stringify(raw).includes('SECRETTOKEN'));
  assert.equal(crypto.decrypt(raw.secrets.webhookUrl, 'integration:google-drive-rapports:webhookUrl'), 'https://discord.com/api/webhooks/1/SECRETTOKEN');
  assert.throws(() => crypto.decrypt(raw.secrets.webhookUrl, 'integration:autre:webhookUrl')); // lié à son instance
  const b = await svc.create(discord('Alertes 2'));
  assert.equal(b.isDefault, false);
  await assert.rejects(svc.create(discord('Alertes 2')), { statusCode: 409 });
});

test('validation : driver inconnu, champ inconnu, secret requis, SSRF métadonnées, chemin relatif', async () => {
  const { svc } = setup();
  await assert.rejects(svc.create({ name: 'x', driver: 'nope', config: {} }), { code: 'invalid_driver' });
  await assert.rejects(svc.create({ name: 'x', driver: 'discord', config: { webhookUrl: 'https://a.io/x', extra: 1 } }), (e) => e.details.includes('extra: unknown'));
  await assert.rejects(svc.create({ name: 'x', driver: 'gotify', config: { url: 'http://gotify.lan' } }), (e) => e.details.includes('token: required'));
  await assert.rejects(svc.create({ name: 'x', driver: 'webhook', config: { url: 'http://169.254.169.254/latest' } }), (e) => e.details.some((d) => d.includes('url_forbidden')));
  await assert.rejects(svc.create({ name: 'x', driver: 'local-fs', config: { basePath: 'relatif/..' } }), (e) => e.details.some((d) => d.startsWith('basePath')));
  await assert.rejects(svc.create({ name: 'x', driver: 'local-fs', config: { basePath: '/mnt/../etc' } }), (e) => e.details.includes('basePath: path_traversal'));
  await assert.rejects(svc.create({ name: 'x', driver: 'google-drive', config: { serviceAccountJson: '{"type":"user"}', folderId: 'a'.repeat(20) } }), (e) => e.details.includes('serviceAccountJson: invalid'));
});

test('défaut unique par catégorie : bascule, suppression → promotion, duplication désactivée avec secrets rechiffrés', async () => {
  const { svc, repo } = setup();
  const a = await svc.create(discord('A')); const b = await svc.create(discord('B'));
  await svc.update(b.id, { isDefault: true });
  assert.deepEqual((await svc.list()).filter((i) => i.isDefault).map((i) => i.id), [b.id]);
  await assert.rejects(svc.update(b.id, { isDefault: false }), { code: 'default_required' });
  const d = await svc.duplicate(a.id);
  assert.equal(d.name, 'A (copie)'); assert.equal(d.enabled, false); assert.equal(d.isDefault, false);
  const raw = repo._all.find((x) => x._id === d.id);
  assert.equal(crypto.decrypt(raw.secrets.webhookUrl, `integration:${d.id}:webhookUrl`), 'https://discord.com/api/webhooks/1/SECRETTOKEN');
  await svc.remove(b.id);
  assert.equal((await svc.list()).find((i) => i.isDefault)?.id, a.id);
});

test('changement de cible : les secrets non re-saisis sont refusés (jamais réutilisés vers un autre hôte)', async () => {
  const { svc } = setup();
  const g = await svc.create({ name: 'G', driver: 'gotify', config: { url: 'http://gotify.lan', token: 'TOK' } });
  await assert.rejects(svc.update(g.id, { config: { url: 'http://autre.lan' } }), (e) => e.details.includes('token: required'));
  await svc.update(g.id, { config: { url: 'http://gotify.lan', token: '********' } }); // même cible, masque = inchangé
  const ok = await svc.update(g.id, { config: { url: 'http://autre.lan', token: 'NEW' } });
  assert.equal(ok.config.url, 'http://autre.lan');
  assert.equal((await svc.getDecrypted(g.id)).config.token, 'NEW');
});

test('notify : instance par défaut / ciblée, sévérité, désactivée, mauvaise catégorie, échec = résultat + événement', async () => {
  const { svc, calls, events } = setup();
  const f = svc.facadeFor('report-builder');
  assert.deepEqual(await f.notify({ severity: 'info', title: 't', message: 'm' }), { ok: false, code: 'NOT_CONFIGURED' });
  const a = await svc.create(discord('A'));
  assert.deepEqual(await f.notify({ severity: 'critical', title: 'Panne', message: 'm', fields: [{ name: 'k', value: 'v' }] }), { ok: true });
  const embed = calls[0].json.embeds[0];
  assert.equal(embed.color, 0xe74c3c); assert.equal(embed.fields[0].name, 'k'); assert.equal(calls[0].json.username, 'OlogicOS'); assert.match(embed.footer.text, /report-builder/);
  await svc.update(a.id, { enabled: false });
  assert.deepEqual(await f.notify({ instanceId: a.id, title: 't', message: 'm' }), { ok: false, code: 'DISABLED' });
  assert.deepEqual(await f.notify({ instanceId: 'zzz', title: 't', message: 'm' }), { ok: false, code: 'NOT_FOUND' });
  const bad = await svc.create({ name: 'Bad', driver: 'slack', config: { webhookUrl: 'https://hooks.slack.com/fail' } });
  const r = await f.notify({ instanceId: bad.id, severity: 'warning', title: 't', message: 'm' });
  assert.equal(r.ok, false);
  assert.equal(events.filter((e) => e.type === 'core.integration.failed').length, 1);
  await f.notify({ instanceId: bad.id, title: 't', message: 'm' });
  assert.equal(events.filter((e) => e.type === 'core.integration.failed').length, 1); // anti-tempête
  assert.ok(!JSON.stringify(events).includes('hooks.slack.com'));
});

test('drivers de notification : slack Block Kit, gotify priorité, ntfy bearer, telegram échappement, webhook template sans injection', async () => {
  const { svc, calls } = setup();
  const f = svc.facadeFor('m');
  const mk = (name, driver, config) => svc.create({ name, driver, config });
  const s = await mk('S', 'slack', { webhookUrl: 'https://hooks.slack.com/services/x' });
  const g = await mk('G', 'gotify', { url: 'http://gotify.lan', token: 'TK' });
  const n = await mk('N', 'ntfy', { url: 'http://ntfy.lan', topic: 'ops', token: 'BEAR' });
  const t = await mk('T', 'telegram', { botToken: '123:ABC', chatId: '-100123', parseMode: 'MarkdownV2' });
  const w = await mk('W', 'webhook', { url: 'http://10.0.0.9/in', method: 'PUT', authType: 'bearer', authSecret: 'WTOK', payloadTemplate: '{"text":"{{title}} / {{severity}} / {{module}}","nested":{"m":"{{message}}"}}', headers: '{"X-Env":"prod"}' });
  const msg = { severity: 'critical', title: 'T"1', message: 'a_b.c "x"' };
  for (const id of [s.id, g.id, n.id, t.id, w.id]) assert.equal((await f.notify({ instanceId: id, ...msg })).ok, true, id);
  assert.deepEqual(calls[0].json.blocks.map((b) => b.type), ['header', 'section', 'context']);
  assert.equal(calls[1].json.priority, 8); assert.equal(calls[1].headers['x-gotify-key'], 'TK');
  assert.equal(calls[2].headers.authorization, 'Bearer BEAR'); assert.equal(calls[2].headers.priority, '5');
  assert.match(calls[3].json.text, /a\\_b\\\.c/); assert.equal(calls[3].json.parse_mode, 'MarkdownV2'); assert.ok(calls[3].url.includes('/bot123:ABC/'));
  assert.equal(calls[4].method, 'PUT'); assert.deepEqual(calls[4].auth, { type: 'bearer', token: 'WTOK' });
  assert.equal(calls[4].json.text, 'T"1 / critical / m'); assert.equal(calls[4].json.nested.m, 'a_b.c "x"'); assert.equal(calls[4].headers['X-Env'], 'prod');
  assert.deepEqual(renderTemplate({ a: '{{x}}' }, { x: '","evil":"1' }), { a: '","evil":"1' }); // substitution après parsing
});

test('voip-ms-bridge : appel d\'outil interne par numéro, module absent = UNSUPPORTED', async () => {
  const seen = [];
  const { svc } = setup({ callTool: (n, a) => { seen.push([n, a]); return { found: n === 'voip_ms_send_sms', isError: false }; } });
  const b = await svc.create({ name: 'SMS', driver: 'voip-ms-bridge', config: { voipmsInstanceId: 'inst1', smsTo: '5145551212, 4385551212' } });
  assert.equal((await svc.facadeFor('x').notify({ instanceId: b.id, severity: 'critical', title: 'T', message: 'M' })).ok, true);
  assert.equal(seen.length, 2); assert.equal(seen[0][1].destination, '5145551212'); assert.equal(seen[0][1].instanceId, 'inst1');
  const none = setup();
  const n2 = await none.svc.create({ name: 'SMS', driver: 'voip-ms-bridge', config: { voipmsInstanceId: 'i', smsTo: '5145551212' } });
  assert.deepEqual(await none.svc.facadeFor('x').notify({ instanceId: n2.id, title: 't', message: 'm' }), { ok: false, code: 'UNSUPPORTED' });
});

test('email : SMTP (transport injecté, pool réutilisé), destinataires par défaut, HUD, anti-injection, taille PJ ; Resend base64', async () => {
  let created = 0; const sent = [];
  const factories = { smtp: async (opts) => { created++; return { sendMail: async (m) => { sent.push({ opts, m }); }, close() {} }; } };
  const { svc, calls } = setup({ factories });
  const smtp = await svc.create({ name: 'Relais', driver: 'smtp', config: { host: '10.0.0.2', port: 587, username: 'u', password: 'PW', fromAddress: 'noc@ordi-logic.ca', fromName: 'OlogicOS — Ordi-Logic', defaultRecipients: 'a@x.io, b@x.io', ignoreTlsErrors: true } });
  const f = svc.facadeFor('report-builder');
  const html = '<p>rapport</p>';
  assert.equal((await f.email.send({ subject: 'Rapport', html, attachments: [{ filename: 'r.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF') }], hud: { severity: 'warning', title: 'Rapport mensuel' } })).ok, true);
  assert.equal((await f.email.send({ to: 'c@x.io', subject: 'S2', text: 'hi' })).ok, true);
  assert.equal(created, 1); // une seule instance de transport mise en cache
  assert.deepEqual(sent[0].m.to, ['a@x.io', 'b@x.io']); assert.equal(sent[0].opts.auth.pass, 'PW'); assert.equal(sent[0].opts.tls.rejectUnauthorized, false); assert.equal(sent[0].opts.requireTLS, true);
  assert.match(sent[0].m.html, /Rapport mensuel/); assert.match(sent[0].m.html, /<p>rapport<\/p>/); assert.match(sent[0].m.html, /r\.pdf/);
  assert.equal((await f.email.send({ to: 'x@y.io\nBcc: z@y.io', subject: 's', text: 't' })).code, 'INVALID_INPUT');
  assert.equal((await f.email.send({ subject: 's\r\nBcc: evil@x.io', text: 't' })).ok, true);
  assert.ok(!/[\r\n]/.test(sent.at(-1).m.subject));
  assert.equal((await f.email.send({ subject: 's', text: 't', attachments: [{ filename: 'big', content: Buffer.alloc(26 * 1024 * 1024) }] })).code, 'TOO_LARGE');
  await svc.update(smtp.id, { config: { port: 465, security: 'tls' } }); // modification → nouveau transport
  await f.email.send({ subject: 's', text: 't' });
  assert.equal(created, 2);
  const r = await svc.create({ name: 'Resend', driver: 'resend', config: { apiKey: 're_KEY', fromAddress: 'noc@ordi-logic.ca', defaultRecipients: 'a@x.io' } });
  await f.email.send({ instanceId: r.id, subject: 'S', html: '<b>x</b>', attachments: [{ filename: 'a.txt', content: Buffer.from('hello') }] });
  const c = calls.at(-1);
  assert.equal(c.url, 'https://api.resend.com/emails'); assert.equal(c.auth.token, 're_KEY'); assert.equal(c.json.attachments[0].content, Buffer.from('hello').toString('base64'));
  const mg = await svc.create({ name: 'Mailgun', driver: 'mailgun', config: { apiKey: 'key-MG', domain: 'mg.ordi-logic.ca', apiRegion: 'eu', fromAddress: 'noc@ordi-logic.ca', defaultRecipients: 'a@x.io' } });
  await f.email.send({ instanceId: mg.id, subject: 'Sujet', text: 'corps', attachments: [{ filename: 'a.txt', content: Buffer.from('hello') }] });
  const g = calls.at(-1); const raw = g.body.toString('utf8');
  assert.equal(g.url, 'https://api.eu.mailgun.net/v3/mg.ordi-logic.ca/messages'); assert.equal(g.auth.username, 'api'); assert.equal(g.auth.password, 'key-MG');
  assert.match(g.headers['content-type'], /^multipart\/form-data; boundary=/); assert.match(raw, /name="to"\r\n\r\na@x\.io/); assert.match(raw, /name="attachment"; filename="a\.txt"/); assert.match(raw, /hello/);
  await assert.rejects(() => svc.create({ name: 'Bad', driver: 'mailgun', config: { apiKey: 'k', domain: '../x', fromAddress: 'n@x.io' } }));
});

test('local-fs : upload/list/download/delete, traversal et lien symbolique refusés, écriture atomique', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ologicos-fs-')); const outside = mkdtempSync(path.join(tmpdir(), 'ologicos-out-'));
  writeFileSync(path.join(outside, 'secret.txt'), 'S');
  symlinkSync(outside, path.join(root, 'lien')); mkdirSync(path.join(root, 'ok'));
  const { svc } = setup();
  const st = await svc.create({ name: 'NAS', driver: 'local-fs', config: { basePath: root } });
  const s = svc.facadeFor('report-builder').storage;
  const up = await s.upload({ path: 'rapports/2026', filename: 'a.html', bufferOrStream: Buffer.from('<h1>x</h1>'), contentType: 'text/html' });
  assert.equal(up.path, 'rapports/2026/a.html'); assert.equal(readFileSync(path.join(root, 'rapports/2026/a.html'), 'utf8'), '<h1>x</h1>');
  await s.upload({ path: 'rapports', filename: 'b.txt', bufferOrStream: Readable.from(['str', 'eam']) });
  assert.deepEqual((await s.list({ prefix: 'rapports' })).map((f) => f.path).sort(), ['rapports/2026/a.html', 'rapports/b.txt']);
  assert.equal(await (await s.download({ fileIdOrPath: 'rapports/b.txt' })).buffer().then(String), 'stream');
  for (const bad of [{ path: '../evil', filename: 'x' }, { path: 'a', filename: '../x' }, { path: 'lien', filename: 'pwn.txt' }, { path: '/etc', filename: '..' }]) await assert.rejects(s.upload({ ...bad, bufferOrStream: Buffer.from('x') }), IntegrationError, JSON.stringify(bad));
  assert.ok(!existsSync(path.join(outside, 'pwn.txt')));
  await assert.rejects(s.download({ fileIdOrPath: '../../etc/passwd' }), IntegrationError);
  await assert.rejects(s.download({ fileIdOrPath: 'lien/secret.txt' }), IntegrationError);
  await assert.rejects(s.delete({ fileIdOrPath: 'lien/secret.txt' }), IntegrationError);
  await s.delete({ fileIdOrPath: 'rapports/b.txt' });
  assert.deepEqual((await s.list({})).map((f) => f.name), ['a.html']);
  const t = await svc.test(st.id);
  assert.equal(t.ok, true); assert.ok(t.latencyMs >= 0);
  assert.ok(!existsSync(path.join(root, '.ologicos-probe.txt')));
  assert.equal((await svc.get(st.id)).lastTest.ok, true);
});

test('s3 : clés confinées à basePrefix, PUT/GET/LIST/DELETE via client injecté ; google-drive & sftp via fabriques', async () => {
  const log = []; const objects = new Map();
  const s3 = async () => ({ send: async (cmd) => {
    const n = cmd.constructor.name; const i = cmd.input; log.push([n, i.Key ?? i.Prefix]);
    if (n === 'PutObjectCommand') objects.set(i.Key, i.Body);
    if (n === 'GetObjectCommand') return { Body: Readable.from([objects.get(i.Key)]), ContentLength: 3, ContentType: 'text/plain' };
    if (n === 'ListObjectsV2Command') return { Contents: [...objects.keys()].filter((k) => k.startsWith(i.Prefix)).map((Key) => ({ Key, Size: 3, LastModified: new Date() })), IsTruncated: false };
    if (n === 'DeleteObjectCommand') objects.delete(i.Key);
    return {};
  }, destroy() {} });
  const { svc } = setup({ factories: { s3 } });
  await svc.create({ name: 'MinIO', driver: 's3', config: { endpoint: 'http://minio.lan:9000', bucket: 'ologicos', accessKeyId: 'AK', secretAccessKey: 'SK', basePrefix: 'prod' } });
  const s = svc.facadeFor('x').storage;
  await s.upload({ path: 'rapports', filename: 'a.pdf', bufferOrStream: Buffer.from('abc'), contentType: 'application/pdf' });
  assert.deepEqual([...objects.keys()], ['prod/rapports/a.pdf']);
  assert.equal(String(await (await s.download({ fileIdOrPath: 'rapports/a.pdf' })).buffer()), 'abc');
  assert.deepEqual((await s.list({ prefix: 'rapports' })).map((f) => f.path), ['rapports/a.pdf']);
  await assert.rejects(s.download({ fileIdOrPath: '../autre/x' }), IntegrationError);
  await s.delete({ fileIdOrPath: 'rapports/a.pdf' });
  assert.equal(objects.size, 0);

  // Google Drive : sous-dossiers créés sous folderId, id vérifié sous le dossier racine
  const tree = new Map([['ROOTFOLDER000000000', { name: 'root', parents: [] }]]); let n = 0; const mime = new Map();
  const drive = async () => ({ files: {
    list: async ({ q }) => { const nm = /name='([^']+)'/.exec(q)?.[1]; const par = /'([^']+)' in parents/.exec(q)?.[1]; return { data: { files: [...tree].filter(([, v]) => v.name === nm && v.parents[0] === par).map(([id]) => ({ id })) } }; },
    create: async ({ requestBody: r, media }) => { const id = `ID${++n}`.padEnd(22, 'x'); tree.set(id, { name: r.name, parents: r.parents, body: media ? 'data' : null }); mime.set(id, r.mimeType); return { data: { id, size: '4' } }; },
    get: async ({ fileId, alt }) => alt ? { data: Readable.from(['data']) } : { data: { id: fileId, name: tree.get(fileId)?.name, parents: tree.get(fileId)?.parents } },
    delete: async ({ fileId }) => { tree.delete(fileId); },
  } });
  const sa = JSON.stringify({ type: 'service_account', client_email: 'sa@p.iam.gserviceaccount.com', private_key: 'KEY' });
  const d = setup({ factories: { drive } });
  await d.svc.create({ name: 'Drive Clients', driver: 'google-drive', config: { serviceAccountJson: sa, folderId: 'ROOTFOLDER000000000' } });
  const up = await d.svc.facadeFor('x').storage.upload({ path: 'client-a/2026', filename: 'r.pdf', bufferOrStream: Buffer.from('data') });
  assert.equal(up.size, 4); assert.equal([...tree.values()].filter((v) => mime && v.name === 'client-a').length, 1);
  await d.svc.facadeFor('x').storage.upload({ path: 'client-a/2026', filename: 'r2.pdf', bufferOrStream: Buffer.from('data') });
  assert.equal([...tree.values()].filter((v) => v.name === '2026').length, 1); // dossier réutilisé
  tree.set('FOREIGNFILE0000000000', { name: 'x', parents: ['AUTRE'] });
  await assert.rejects(d.svc.facadeFor('x').storage.download({ instanceId: undefined, fileIdOrPath: 'FOREIGNFILE0000000000' }), IntegrationError);

  // SFTP : connexion éphémère (fermée après chaque opération), basePath confiné
  const ops = []; const files = new Map();
  const sftp = async () => ({ connect: async (o) => ops.push(['connect', o.hostHash, !!o.hostVerifier]), end: async () => ops.push(['end']), mkdir: async () => {}, put: async (b, p) => files.set(p, b), posixRename: async (a, b) => { files.set(b, files.get(a)); files.delete(a); }, delete: async (p) => files.delete(p), exists: async (p) => (files.has(p) ? '-' : false), stat: async (p) => ({ isFile: files.has(p), size: 3 }), get: async (p) => files.get(p), list: async () => [{ name: 'a.sql', type: '-', size: 3, modifyTime: 1 }] });
  const sf = setup({ factories: { sftp } });
  await sf.svc.create({ name: 'SFTP', driver: 'sftp', config: { host: '10.0.0.5', username: 'u', password: 'p', basePath: '/srv/backups', hostKeySha256: 'SHA256:AAAA' } });
  await sf.svc.facadeFor('x').storage.upload({ path: 'sql', filename: 'a.sql', bufferOrStream: Buffer.from('abc') });
  assert.ok(files.has('/srv/backups/sql/a.sql')); assert.deepEqual(ops.slice(0, 1), [['connect', 'sha256', true]]); assert.equal(ops.at(-1)[0], 'end');
  await assert.rejects(sf.svc.facadeFor('x').storage.download({ fileIdOrPath: '../../etc/passwd' }), IntegrationError);
});

test('rotation : les secrets des connecteurs sont rechiffrés avec la clé courante', async () => {
  const { svc, repo } = setup();
  await svc.create(discord('R'));
  const next = createCrypto({ masterKey: 'f'.repeat(64), masterKeyId: 'k2', oldKeys: `k1:${'e'.repeat(64)}` });
  const dry = await rotateIntegrationSecrets({ repo, crypto: next, dryRun: true });
  assert.equal(dry.rotated, 1); assert.equal(repo._all[0].secrets.webhookUrl.v, 'k1');
  const r = await rotateIntegrationSecrets({ repo, crypto: next });
  assert.deepEqual([r.rotated, r.failed.length], [1, 0]); assert.equal(repo._all[0].secrets.webhookUrl.v, 'k2');
  assert.equal(next.decrypt(repo._all[0].secrets.webhookUrl, 'integration:r:webhookUrl'), 'https://discord.com/api/webhooks/1/SECRETTOKEN');
});

test('erreurs : codes génériques, sans message brut', () => {
  assert.equal(toIntegrationError(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1 password=abc'), { code: 'ECONNREFUSED' })).code, 'CONNECT');
  assert.equal(toIntegrationError({ $metadata: { httpStatusCode: 403 } }).code, 'AUTH');
  assert.equal(toIntegrationError(new Error('boom password=abc')).message, 'FAILED');
  assert.equal(streamToBuffer.length >= 1, true);
});
