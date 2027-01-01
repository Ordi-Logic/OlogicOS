import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import ssh2 from 'ssh2';
import { ed25519KeyPair } from '../test-ssh-keys.js';
import { createSshConnector, shellQuote, normalizeFingerprint } from './ssh.js';

const { Server } = ssh2;
let server, port, fingerprintHex, connections = 0, liveSessions = 0, maxLive = 0;
const target = (extra = {}) => ({ host: '127.0.0.1', port, username: 'u', password: 'pw', ...extra });
const code = (p) => p.then(() => 'no-error', (e) => e.code);

before(async () => {
  const keys = ed25519KeyPair();
  const blob = Buffer.from(keys.public.split(' ')[1], 'base64'); // blob de clé publique OpenSSH
  fingerprintHex = createHash('sha256').update(blob).digest('hex');

  server = new Server({ hostKeys: [keys.private] }, (client) => {
    connections++;
    client.on('error', () => {});
    client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'u' && ctx.password === 'pw' ? ctx.accept() : ctx.reject(['password'])));
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept();
      session.on('pty', (a) => a());
      session.on('shell', (accept2) => {
        const st = accept2();
        st.write('sw>');
        let line = '';
        st.on('data', (d) => {
          for (const ch of d.toString()) {
            if (ch !== '\r') { line += ch; continue; }
            const c = line; line = '';
            if (c === 'exit') { st.end(); return; }
            st.write(`\r\n${c === 'show' ? 'out1\r\nout2' : `?${c}`}\r\nsw>`);
          }
        });
      });
      session.on('exec', (accept2, _rej, info) => {
        const stream = accept2();
        liveSessions++; maxLive = Math.max(maxLive, liveSessions);
        const end = (c) => { liveSessions--; stream.exit(c); stream.end(); };
        const cmd = info.command;
        if (cmd === 'echo hi') { stream.write('hi\n'); return end(0); }
        if (cmd === 'fail') { stream.stderr.write('bad\n'); return end(3); }
        if (cmd === 'hang') return; // ne se termine jamais
        if (cmd === 'big') { stream.write('x'.repeat(100_000)); return end(0); }
        if (cmd === 'cat') { stream.on('data', (d) => stream.write(d)); stream.on('end', () => end(0)); return; }
        if (cmd === 'slow') return setTimeout(() => { stream.write('done\n'); end(0); }, 60);
        stream.write(`unknown:${cmd}\n`); end(127);
      });
    }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => server.close());

test('exec : stdout, stderr, code de sortie non nul sans exception', async () => {
  const ssh = createSshConnector();
  assert.deepEqual(await ssh.exec(target(), 'echo hi'), { code: 0, signal: null, stdout: 'hi\n', stderr: '', truncated: false });
  const f = await ssh.exec(target(), 'fail');
  assert.equal(f.code, 3);
  assert.equal(f.stderr, 'bad\n');
  await ssh.close();
});

test('exec : onData diffuse stdout/stderr en direct sans changer le résultat ; une exception du rappel est ignorée', async () => {
  const ssh = createSshConnector();
  const seen = [];
  const r = await ssh.exec(target(), 'fail', { onData: (t, w) => seen.push([w, t]) });
  assert.deepEqual(seen, [['stderr', 'bad\n']]);
  assert.equal(r.code, 3); assert.equal(r.stderr, 'bad\n');
  const r2 = await ssh.exec(target(), 'echo hi', { onData: () => { throw new Error('boom'); } });
  assert.equal(r2.stdout, 'hi\n');
  await ssh.close();
});

test('pool : connexion réutilisée ; identifiants différents → connexion distincte', async () => {
  const ssh = createSshConnector();
  const before = connections;
  for (let i = 0; i < 5; i++) await ssh.exec(target(), 'echo hi');
  assert.equal(connections - before, 1);
  assert.equal(ssh.stats().connections, 1);
  await Promise.all([ssh.exec(target(), 'echo hi'), ssh.exec(target(), 'echo hi'), ssh.exec(target(), 'echo hi')]);
  assert.equal(connections - before, 1, 'appels concurrents : toujours une seule connexion');
  assert.equal(await code(ssh.exec(target({ password: 'autre' }), 'echo hi')), 'AUTH');
  assert.equal(ssh.stats().connections, 1, 'la connexion en échec est retirée du pool');
  await ssh.close();
});

test('erreurs de connexion : AUTH, CONNECT, validation', async () => {
  const ssh = createSshConnector({ connectTimeoutMs: 2000 });
  assert.equal(await code(ssh.exec(target({ password: 'mauvais' }), 'echo hi')), 'AUTH');
  assert.equal(await code(ssh.exec(target({ port: 1 }), 'echo hi')), 'CONNECT');
  assert.equal(await code(ssh.exec(target({ password: undefined }), 'echo hi')), 'INVALID_TARGET');
  assert.equal(await code(ssh.exec(target({ host: 'a b;rm' }), 'echo hi')), 'INVALID_TARGET');
  assert.equal(await code(ssh.exec(target(), '  ')), 'INVALID_TARGET');
  await ssh.close();
});

test('clé d\'hôte : épinglée OK (hex et SHA256:b64), différente → HOST_KEY, hostKey() la révèle', async () => {
  const ssh = createSshConnector();
  const b64 = `SHA256:${Buffer.from(fingerprintHex, 'hex').toString('base64').replace(/=+$/, '')}`;
  assert.equal((await ssh.exec(target({ hostKeySha256: fingerprintHex }), 'echo hi')).code, 0);
  assert.equal((await ssh.exec(target({ hostKeySha256: b64 }), 'echo hi')).code, 0);
  assert.equal(await code(ssh.exec(target({ hostKeySha256: 'a'.repeat(64) }), 'echo hi')), 'HOST_KEY');
  const probed = await ssh.hostKey({ host: '127.0.0.1', port });
  assert.equal(probed.sha256Hex, fingerprintHex);
  assert.equal(probed.sha256, b64);
  assert.equal(normalizeFingerprint(probed.sha256), fingerprintHex);
  await ssh.close();
});

test('timeout : commande interrompue, la connexion reste utilisable', async () => {
  const ssh = createSshConnector();
  assert.equal(await code(ssh.exec(target(), 'hang', { timeoutMs: 150 })), 'TIMEOUT');
  assert.equal((await ssh.exec(target(), 'echo hi')).stdout, 'hi\n');
  await ssh.close();
});

test('sortie tronquée à maxBytes ; stdin transmis', async () => {
  const ssh = createSshConnector();
  const r = await ssh.exec(target(), 'big', { maxBytes: 1000 });
  assert.equal(r.truncated, true);
  assert.equal(r.stdout.length, 1000);
  assert.equal((await ssh.exec(target(), 'cat', { stdin: 'bonjour' })).stdout, 'bonjour');
  await ssh.close();
});

test('canaux simultanés plafonnés par connexion (maxChannels)', async () => {
  const ssh = createSshConnector({ maxChannels: 2 });
  liveSessions = 0; maxLive = 0; // « hang » des tests précédents ne se termine jamais côté serveur
  const rs = await Promise.all(Array.from({ length: 6 }, () => ssh.exec(target(), 'slow')));
  assert.ok(rs.every((r) => r.stdout === 'done\n'));
  assert.ok(maxLive <= 2, `max simultané = ${maxLive}`);
  await ssh.close();
});

test('connexion inactive fermée après idleMs, recréée au besoin', async () => {
  const ssh = createSshConnector({ idleMs: 50 });
  await ssh.exec(target(), 'echo hi');
  assert.equal(ssh.stats().connections, 1);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(ssh.stats().connections, 0);
  assert.equal((await ssh.exec(target(), 'echo hi')).code, 0);
  await ssh.close();
});

test('close() : plus d\'exécution possible', async () => {
  const ssh = createSshConnector();
  await ssh.exec(target(), 'echo hi');
  await ssh.close();
  assert.equal(await code(ssh.exec(target(), 'echo hi')), 'CLOSED');
});

test('shellQuote neutralise les injections', () => {
  assert.equal(shellQuote("a'b"), "'a'\\''b'");
  assert.equal(shellQuote('$(rm -rf /); `x`'), "'$(rm -rf /); `x`'");
});

test('shell : session interactive expect/writeln, canal libéré à close()', async () => {
  const ssh = createSshConnector();
  const s = await ssh.shell(target());
  await s.expect(/sw>$/);
  s.writeln('show');
  const r = await s.expect(/sw>$/);
  assert.match(r.before, /out1\r\nout2/);
  s.writeln('exit');
  assert.equal(await code(s.expect(/jamais/, { timeoutMs: 2000 })), 'CLOSED');
  s.close();
  assert.equal(await code(s.expect(/x/, { timeoutMs: 100 })), 'CLOSED');
  assert.equal(await code(ssh.shell(target({ password: 'mauvais' }))), 'AUTH');
  await ssh.close();
});

test('shell dédié : connexion hors pool, fermée avec le shell', async () => {
  const ssh = createSshConnector();
  const s = await ssh.shell(target(), { dedicated: true });
  assert.equal(ssh.stats().connections, 0);
  s.close();
  const again = await ssh.shell(target(), { dedicated: true });
  again.close();
  await ssh.close();
});

test('shell : timeout sur motif absent', async () => {
  const ssh = createSshConnector();
  const s = await ssh.shell(target());
  await s.expect(/sw>$/);
  assert.equal(await code(s.expect(/jamais/, { timeoutMs: 100 })), 'TIMEOUT');
  s.close();
  await ssh.close();
});

test('pty : flux brut, écriture, resize, fermeture distante puis locale (une seule fois)', async () => {
  const ssh = createSshConnector();
  let out = ''; const closes = [];
  const p = await ssh.pty(target(), { cols: 100, rows: 30, onData: (b) => { out += b.toString(); }, onClose: (r) => closes.push(r) });
  await new Promise((r) => setTimeout(r, 100));
  assert.match(out, /sw>/);
  p.write('show\r');
  await new Promise((r) => setTimeout(r, 100));
  assert.match(out, /out1\r\nout2/);
  p.resize(120, 40); // ne lève pas
  p.write('exit\r');
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(closes, ['closed']);
  p.close(); p.write('x'); p.resize(10, 10); // idempotent après fermeture
  assert.equal(closes.length, 1);

  const p2 = await ssh.pty(target(), {});
  let c2 = 0; // close local : onClose non fourni, ne lève pas
  p2.close(); c2++;
  assert.equal(c2, 1);
  assert.equal(await code(ssh.pty(target({ password: 'mauvais' }))), 'AUTH');
  await ssh.close();
});

test('pool : l\'attente d\'un canal est bornée et rejetée à la fermeture', async () => {
  const short = createSshConnector({ maxChannels: 1, channelWaitMs: 40 });
  await short.exec(target(), 'echo hi');
  const busy = code(short.exec(target(), 'hang', { timeoutMs: 400 }));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await code(short.exec(target(), 'echo hi')), 'TIMEOUT');
  await short.close(); await busy;

  const ssh = createSshConnector({ maxChannels: 1 });
  await ssh.exec(target(), 'echo hi'); // connexion établie avant de remplir le seul canal
  const first = code(ssh.exec(target(), 'hang', { timeoutMs: 400 }));
  await new Promise((r) => setTimeout(r, 100));
  const second = code(ssh.exec(target(), 'echo hi'));
  await new Promise((r) => setTimeout(r, 20));
  await ssh.close();
  assert.equal(await second, 'CLOSED');
  await first;
});

test('close() pendant la connexion : les appelants sont rejetés, jamais bloqués', async () => {
  const ssh = createSshConnector();
  const pending = code(ssh.exec(target(), 'echo hi'));
  await new Promise((r) => setImmediate(r));
  await ssh.close();
  assert.match(await pending, /^(CONNECT|CLOSED)$/);
});
