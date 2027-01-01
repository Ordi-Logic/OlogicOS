import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createTelnetConnector } from './telnet.js';

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251;
let server, port;
const sockets = new Set();
const clientReplies = []; // octets IAC reçus du client
let mode = 'normal';

// Serveur d'équipement factice : négociation IAC, login, prompt « router> », pager.
before(async () => {
  server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('error', () => {});
    let state = 'user'; let line = ''; let user = ''; let chunk = '';
    const send = (s) => sock.write(s);

    if (mode === 'split-iac') {
      sock.write(Buffer.from([IAC])); // la séquence IAC WILL ECHO est coupée en deux paquets TCP
      setTimeout(() => { sock.write(Buffer.from([WILL, 1])); sock.write('login: '); }, 30);
    } else if (mode === 'silent') {
      return; // ne dit rien : pour tester les timeouts
    } else if (mode === 'drop') {
      sock.write('login: '); setTimeout(() => sock.destroy(), 40);
    } else if (mode === 'flood') {
      sock.write('A'.repeat(2_000_000));
    } else {
      sock.write(Buffer.from([IAC, WILL, 1, IAC, DO, 24, IAC, WILL, 3])); // ECHO, TTYPE, SGA
      sock.write('login: ');
    }

    sock.on('data', (buf) => {
      // Sépare octets de négociation et texte
      let text = '';
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === IAC && buf[i + 1] >= WILL && buf[i + 1] <= DONT) { clientReplies.push([buf[i + 1], buf[i + 2]]); i += 2; } else text += String.fromCharCode(buf[i]);
      }
      for (const ch of text) {
        if (ch === ' ' && state === 'endless') { setTimeout(() => send(`${chunk}\r\n--More--`), 5); continue; }
        if (ch === ' ' && state === 'more') { state = 'cmd'; send('line2\r\nrouter> '); continue; }
        if (ch !== '\n' && ch !== '\r') { line += ch; continue; }
        if (ch === '\n' || !line) { if (!line) continue; }
        const l = line; line = '';
        if (state === 'user') { user = l; state = 'pass'; send('Password: '); }
        else if (state === 'pass') {
          if (user === 'admin' && l === 'pw') { state = 'cmd'; send('\r\nWelcome\r\nrouter> '); }
          else { state = 'user'; send('\r\nLogin incorrect\r\nlogin: '); }
        } else if (state === 'cmd') {
          if (l === 'show ver') send(`${l}\r\nIOS 1.0\r\nrouter> `);
          else if (l === 'show long') { state = 'more'; send(`${l}\r\nline1\r\n--More--`); }
          else if (mode === 'pager') { state = 'endless'; chunk = l === 'big' ? 'x'.repeat(3000) : '.'; send(`${l}\r\n--More--`); }
          else if (l === 'iac') send(Buffer.concat([Buffer.from(`${l}\r\nbyte:`), Buffer.from([IAC, IAC]), Buffer.from('\r\nrouter> ')]));
          else send(`${l}\r\n% Unknown\r\nrouter> `);
        }
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => { server.close(); for (const s of sockets) s.destroy(); });

const target = () => ({ host: '127.0.0.1', port });
const code = (p) => p.then(() => 'no-error', (e) => e.code);
const creds = { username: 'admin', password: 'pw' };

test('login + commandes : sorties, écho retiré', async () => {
  mode = 'normal';
  const t = createTelnetConnector();
  const r = await t.exec(target(), { ...creds, commands: ['show ver', 'bogus'] });
  assert.deepEqual(r, [{ command: 'show ver', output: 'IOS 1.0' }, { command: 'bogus', output: '% Unknown' }]);
  await t.close();
});

test('négociation IAC : ECHO/SGA acceptés, option inconnue refusée, pas de boucle', async () => {
  mode = 'normal'; clientReplies.length = 0;
  const t = createTelnetConnector();
  await t.exec(target(), { ...creds, commands: ['show ver'] });
  assert.deepEqual(clientReplies.sort(), [[DO, 1], [DO, 3], [WONT, 24]].sort());
  await t.close();
});

test('pager --More-- : espace envoyé automatiquement', async () => {
  mode = 'normal';
  const t = createTelnetConnector();
  const [r] = await t.exec(target(), { ...creds, commands: ['show long'] });
  assert.equal(r.output.replace(/\s+/g, ' '), 'line1 line2');
  await t.close();
});

test('IAC IAC = octet 255 littéral', async () => {
  mode = 'normal';
  const s = await createTelnetConnector().open(target());
  await s.expect('login:');
  s.writeln('admin'); await s.expect('Password:'); s.writeln('pw'); await s.expect('router>');
  s.writeln('iac');
  const r = await s.expect('router>');
  // En UTF-8, 0xFF seul n'est pas valide (U+FFFD) ; l'essentiel : le parseur ne s'est pas désynchronisé
  // (0xFF n'a pas été pris pour une commande) et le prompt suivant est bien reçu.
  assert.ok(r.output.includes('byte:') && r.output.endsWith('router>'), JSON.stringify(r.output));
  s.close();

  const l1 = await createTelnetConnector().open({ ...target(), encoding: 'latin1' });
  await l1.expect('login:'); l1.writeln('admin'); await l1.expect('Password:'); l1.writeln('pw'); await l1.expect('router>');
  l1.writeln('iac');
  assert.ok((await l1.expect('router>')).output.includes('byte:ÿ'), 'IAC IAC = 0xFF littéral en latin1');
  l1.close();
});

test('séquence IAC coupée sur deux paquets TCP', async () => {
  mode = 'split-iac'; clientReplies.length = 0;
  const s = await createTelnetConnector().open(target());
  const r = await s.expect('login:');
  assert.equal(r.output, 'login:', 'aucun octet de négociation ne fuit dans le texte');
  await new Promise((res) => setTimeout(res, 80)); // le serveur reçoit la réponse du client un instant après
  assert.deepEqual(clientReplies, [[DO, 1]]);
  s.close();
});

test('mauvais mot de passe → AUTH', async () => {
  mode = 'normal';
  const t = createTelnetConnector();
  assert.equal(await code(t.exec(target(), { username: 'admin', password: 'faux', commands: ['show ver'] })), 'AUTH');
  await t.close();
});

test('timeout si le motif n\'arrive pas ; connexion refusée ; fermeture par le pair', async () => {
  const t = createTelnetConnector();
  mode = 'silent';
  const s = await t.open(target());
  assert.equal(await code(s.expect('login:', { timeoutMs: 100 })), 'TIMEOUT');
  s.close();
  assert.equal(await code(t.open({ host: '127.0.0.1', port: 1 })), 'CONNECT');
  mode = 'drop';
  const s2 = await t.open(target());
  await s2.expect('login:');
  assert.equal(await code(s2.expect('jamais', { timeoutMs: 2000 })), 'CLOSED');
  await t.close();
});

test('tampon borné', async () => {
  mode = 'flood';
  const t = createTelnetConnector({ maxBufferBytes: 100_000 });
  const s = await t.open(target());
  assert.equal(await code(s.expect('jamais', { timeoutMs: 3000 })), 'TOO_LARGE');
  await t.close();
});

test('validation de la cible', async () => {
  const t = createTelnetConnector();
  assert.equal(await code(t.open({ host: 'a b' })), 'INVALID_TARGET');
  assert.equal(await code(t.open({ host: '127.0.0.1', port: 70000 })), 'INVALID_TARGET');
});

test('pagination sans fin : sortie plafonnée et durée d\'une commande bornée', async () => {
  mode = 'pager';
  const t = createTelnetConnector({ maxBufferBytes: 10_000 });
  assert.equal(await code(t.exec(target(), { ...creds, commands: ['big'], timeoutMs: 2000 })), 'TOO_LARGE');
  assert.equal(await code(t.exec(target(), { ...creds, commands: ['slow'], timeoutMs: 2000, commandTimeoutMs: 200 })), 'TIMEOUT');
  mode = 'normal';
  await t.close();
});

test('close() pendant la connexion : open() échoue et aucune session ne reste', async () => {
  mode = 'silent';
  const t = createTelnetConnector();
  let session;
  const pending = t.open(target()).then((s) => { session = s; return 'opened'; }, (e) => e.code);
  await t.close();
  const outcome = await pending;
  session?.close();
  assert.equal(outcome, 'CLOSED');
});
