// Connecteur WinRM face à un faux serveur HTTP.sys local : handshake NTLM lié à la connexion, épinglage TLS, PSRP de bout en bout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, createHmac, X509Certificate } from 'node:crypto';
import { createWinrmConnector, resourceUriOf } from './index.js';
import { ntowfv2, rc4, channelBindingHash } from './ntlm.js';
import * as P from './psrp.js';

const PASSWORD = 'Corr3ct-Horse!';
const hmac = (k, ...p) => { const h = createHmac('md5', k); p.forEach((x) => h.update(x)); return h.digest(); };

function challengeMessage() {
  const av = (id, value) => { const h = Buffer.alloc(4); h.writeUInt16LE(id, 0); h.writeUInt16LE(value.length, 2); return Buffer.concat([h, value]); };
  const ts = Buffer.alloc(8, 7);
  const info = Buffer.concat([av(2, Buffer.from('LAB', 'utf16le')), av(7, ts), Buffer.alloc(4)]);
  const m = Buffer.alloc(56);
  m.write('NTLMSSP\0', 'latin1'); m.writeUInt32LE(2, 8); m.writeUInt32LE(0xe28a8215, 20);
  Buffer.from('1122334455667788', 'hex').copy(m, 24);
  m.writeUInt16LE(info.length, 40); m.writeUInt16LE(info.length, 42); m.writeUInt32LE(56, 44);
  return Buffer.concat([m, info]);
}

/** Vérifie un message type 3 comme le ferait un serveur : preuve NTLMv2, MIC, channel binding. */
function verifyType3(type1, challenge, type3, certRaw) {
  const field = (i) => type3.subarray(type3.readUInt32LE(16 + i * 8), type3.readUInt32LE(16 + i * 8) + type3.readUInt16LE(12 + i * 8));
  const nt = field(1); const domain = field(2).toString('utf16le'); const user = field(3).toString('utf16le');
  const key = ntowfv2(PASSWORD, user, domain);
  const proof = hmac(key, challenge.subarray(24, 32), nt.subarray(16));
  if (!proof.equals(nt.subarray(0, 16))) return false;
  const exported = rc4(hmac(key, proof), field(5));
  const zeroed = Buffer.from(type3); zeroed.fill(0, 72, 88);
  if (!hmac(exported, type1, challenge, zeroed).equals(type3.subarray(72, 88))) return false;
  if (certRaw && !nt.includes(channelBindingHash(createHash('sha256').update(certRaw).digest()))) return false;
  return true;
}

const stateXml = (name, value) => `<Obj RefId="0"><MS><I32 N="${name}">${value}</I32></MS></Obj>`;
let oid = 100;
const reply = (type, rpid, pid, xml) => Buffer.concat(P.fragment(P.encodeMessage(type, rpid, pid, xml, 1), oid++, 40));

function fakeWinrm({ tlsOptions = null, certRaw = null, respond, hang = false } = {}) {
  const seen = { actions: [], resourceUris: new Set(), pipelines: [], type3: 0, bodies: [] };
  const sockets = new WeakMap();
  const challenge = challengeMessage();
  let rpid = null; let pid = null; let phase = 'pool';
  const handler = (req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.bodies.push(body);
      const auth = /^Negotiate (.+)$/.exec(req.headers.authorization ?? '');
      let st = sockets.get(req.socket);
      if (auth) {
        const tok = Buffer.from(auth[1], 'base64');
        if (tok.readUInt32LE(8) === 1) {
          sockets.set(req.socket, { type1: tok, ok: false });
          res.writeHead(401, { 'WWW-Authenticate': `Negotiate ${challenge.toString('base64')}`, 'Content-Length': 0 }); return res.end();
        }
        seen.type3++;
        if (!st || !verifyType3(st.type1, challenge, tok, certRaw)) { res.writeHead(401, { 'Content-Length': 0 }); return res.end(); }
        st.ok = true;
      }
      if (!st?.ok) { res.writeHead(401, { 'WWW-Authenticate': 'Negotiate', 'Content-Length': 0 }); return res.end(); }
      if (hang) return undefined;
      const action = /<a:Action[^>]*>([^<]+)</.exec(body)[1].split('/').pop();
      seen.actions.push(action);
      seen.resourceUris.add(/<w:ResourceURI[^>]*>([^<]+)</.exec(body)[1]);
      let out = '';
      if (action === 'Create') {
        const d = P.createDefragmenter();
        const msgs = d.push(Buffer.from(/<creationXml[^>]*>([^<]+)</.exec(body)[1], 'base64'));
        assert.deepEqual(msgs.map((m) => m.type), [P.MSG.SESSION_CAPABILITY, P.MSG.INIT_RUNSPACEPOOL]);
        rpid = msgs[0].rpid; phase = 'pool';
        out = '<w:Selector Name="ShellId">11111111-2222-3333-4444-555555555555</w:Selector>';
      } else if (action === 'Command') {
        const [msg] = P.createDefragmenter().push(Buffer.from(/<rsp:Arguments>([^<]+)</.exec(body)[1], 'base64'));
        pid = msg.pid; seen.pipelines.push(msg.xml); phase = 'pipeline';
        out = `<rsp:CommandId>${/CommandId="([^"]+)"/.exec(body)[1]}</rsp:CommandId>`;
      } else if (action === 'Receive') {
        let bytes;
        if (phase === 'pool') bytes = reply(P.MSG.RUNSPACEPOOL_STATE, rpid, P.EMPTY_GUID, stateXml('RunspaceState', 2));
        else bytes = Buffer.concat(respond(seen.pipelines.at(-1), seen.pipelines.length - 1).map(([type, xml]) => reply(type, rpid, pid, xml)));
        out = `<rsp:Stream Name="stdout">${bytes.toString('base64')}</rsp:Stream>`;
      }
      res.writeHead(200, { 'Content-Type': 'application/soap+xml' });
      return res.end(`<s:Envelope><s:Body>${out}</s:Body></s:Envelope>`);
    });
  };
  const server = tlsOptions ? https.createServer(tlsOptions, handler) : http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}
const stop = (s) => { s.server.closeAllConnections(); s.server.close(); };
const ok = (text) => () => [[P.MSG.PIPELINE_OUTPUT, `<S>${P.escapeString(text)}</S>`], [P.MSG.PIPELINE_STATE, stateXml('PipelineState', 4)]];
const target = (port, extra = {}) => ({ host: '127.0.0.1', port, useSsl: false, username: 'svc_ologicos', password: PASSWORD, ...extra });
const PIPE = [{ name: 'Get-CimInstance', params: { ClassName: 'Win32_OperatingSystem' } }, { name: 'ConvertTo-Json', params: { Compress: true } }];
const winrm = createWinrmConnector();

test('CLIXML : échappement réversible, valeurs hostiles inertes', () => {
  for (const s of ['simple', 'a\nb\r\tc', '_x000A_ littéral', '<S N="Cmd">Remove-Item</S>', 'é € 😀', '{"a":"C:\\\\x"}']) assert.equal(P.unescapeString(P.escapeString(s)), s, s);
  const xml = P.createPipelineXml([{ name: 'Restart-Service', params: { Name: '</S><S N="Cmd">Remove-Item' } }]);
  assert.equal(xml.match(/<S N="Cmd">/g).length, 1);
  assert.match(xml, /<B N="IsScript">false<\/B>/);
  assert.throws(() => P.createPipelineXml([{ name: 'iex; calc', params: {} }]), { code: 'INVALID_TARGET' });
  assert.throws(() => P.createPipelineXml([{ name: 'Get-Thing', params: { 'bad key': 1 } }]), { code: 'INVALID_TARGET' });
});

test('GUID et fragments : ordre des octets .NET, réassemblage octet par octet', () => {
  assert.equal(P.guidToBytes('00112233-4455-6677-8899-aabbccddeeff').toString('hex'), '33221100554477668899aabbccddeeff');
  const id = '00112233-4455-6677-8899-aabbccddeeff';
  const bytes = Buffer.concat(P.fragment(P.encodeMessage(P.MSG.PIPELINE_OUTPUT, id, id, `<S>${'x'.repeat(500)}</S>`), 9, 64));
  const d = P.createDefragmenter(); const got = [];
  for (const b of bytes) got.push(...d.push(Buffer.from([b])));
  assert.equal(got.length, 1);
  assert.equal(P.outputText(got[0].xml).length, 500);
  assert.throws(() => P.createDefragmenter({ maxBytes: 100 }).push(bytes), { code: 'TOO_LARGE' });
});

test('session complète : NTLM vérifié, plusieurs pipelines, ResourceURI JEA, shell supprimé', async () => {
  const s = await fakeWinrm({ respond: (_xml, i) => (i === 0 ? ok('{"Caption":"Windows Server 2022"}')() : [[P.MSG.ERROR_RECORD, '<Obj RefId="0"><MS><S N="FullyQualifiedErrorId">PathNotFound,Microsoft.PowerShell.Commands.GetItemPropertyCommand</S></MS></Obj>'], [P.MSG.PIPELINE_STATE, stateXml('PipelineState', 4)]]) });
  try {
    const r = await winrm.run(target(s.port, { configurationName: 'OlogicOS-Monitoring' }), [PIPE, [{ name: 'Get-ItemProperty', params: { Path: 'HKLM:\\x' } }]]);
    assert.deepEqual(r, [{ output: ['{"Caption":"Windows Server 2022"}'], errors: [] }, { output: [], errors: ['PathNotFound,Microsoft.PowerShell.Commands.GetItemPropertyCommand'] }]);
    assert.deepEqual([...s.seen.resourceUris], ['http://schemas.microsoft.com/powershell/OlogicOS-Monitoring']);
    assert.equal(s.seen.type3, 1, 'une seule authentification pour toute la session');
    assert.equal(s.seen.actions.at(-1), 'Delete');
    assert.equal(s.seen.bodies.some((b) => b.includes(PASSWORD)), false);
  } finally { stop(s); }
});

test('mauvais mot de passe : AUTH, sans secret dans l\'erreur', async () => {
  const s = await fakeWinrm({ respond: ok('') });
  try {
    await assert.rejects(winrm.run(target(s.port, { password: 'nope-SECRET' }), [PIPE]), (e) => e.code === 'AUTH' && !e.message.includes('SECRET'));
  } finally { stop(s); }
});

test('délai dépassé : TIMEOUT', async () => {
  const s = await fakeWinrm({ respond: ok(''), hang: true });
  try {
    await assert.rejects(winrm.run(target(s.port), [PIPE], { timeoutMs: 400 }), { code: 'TIMEOUT' });
  } finally { stop(s); }
});

test('validation de la cible : Kerberos non pris en charge, nom de configuration contrôlé', async () => {
  await assert.rejects(winrm.run(target(1, { auth: 'kerberos' }), [PIPE]), { code: 'AUTH_UNSUPPORTED' });
  await assert.rejects(winrm.run(target(1, { configurationName: '../x' }), [PIPE]), { code: 'INVALID_TARGET' });
  assert.equal(resourceUriOf(''), 'http://schemas.microsoft.com/powershell/Microsoft.PowerShell');
});

let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { hasOpenssl = false; }

test('TLS : auto-signé refusé par défaut, accepté en insecure avec channel binding, épinglage respecté', { skip: !hasOpenssl }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ologicos-winrm-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-subj', '/CN=winrm-test', '-days', '1', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
  const cert = readFileSync(join(dir, 'c.pem'));
  const certRaw = new X509Certificate(cert).raw;
  const s = await fakeWinrm({ tlsOptions: { key: readFileSync(join(dir, 'k.pem')), cert }, certRaw, respond: ok('[]') });
  const fp = createHash('sha256').update(certRaw).digest('hex');
  try {
    const t = (extra) => target(s.port, { useSsl: true, ...extra });
    await assert.rejects(winrm.run(t({ insecure: false }), [PIPE]), { code: 'TLS' });
    assert.deepEqual(await winrm.run(t({ insecure: true }), [PIPE]), [{ output: ['[]'], errors: [] }]);
    assert.deepEqual(await winrm.run(t({ certSha256: fp }), [PIPE]), [{ output: ['[]'], errors: [] }]);
    const before = s.seen.type3;
    await assert.rejects(winrm.run(t({ certSha256: 'ab'.repeat(32) }), [PIPE]), { code: 'HOST_KEY' });
    assert.equal(s.seen.type3, before, 'aucune réponse NTLM envoyée vers un certificat non épinglé');
    assert.equal(await winrm.certFingerprint({ host: '127.0.0.1', port: s.port }), fp);
  } finally { stop(s); rmSync(dir, { recursive: true, force: true }); }
});
