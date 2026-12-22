import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTranscript } from './transcript.js';

test('ANSI, OSC et jeux de caractères retirés', () => {
  const t = createTranscript();
  t.write('\x1b[1;32mroot@h\x1b[0m:\x1b[34m~\x1b[0m# ls\r\n\x1b]0;titre\x07a  b\r\n\x1b(B\x1b[?2004hok\r\n');
  assert.equal(t.text(), 'root@h:~# ls\na  b\nok');
});

test('retour chariot, backspace et effacement de ligne appliqués', () => {
  const t = createTranscript();
  t.write('abcX\bd\r\n');
  t.write('progress 10%\rprogress 99%\r\n');
  t.write('hello\x1b[3D\x1b[K!\r\n');
  assert.equal(t.text(), 'abcd\nprogress 99%\nhe!');
});

test('séquences coupées entre deux fragments et UTF-8 multi-octets', () => {
  const t = createTranscript();
  const b = Buffer.from('é\x1b[31mrouge\x1b[0m\r\n');
  t.write(b.subarray(0, 1)); t.write(b.subarray(1, 4)); t.write(b.subarray(4));
  assert.equal(t.text(), 'érouge');
});

test('saisie après un prompt Password: masquée', () => {
  const t = createTranscript();
  t.write('user@h\'s password: ');
  t.write('hunter2\r\nWelcome\r\n');
  assert.ok(!t.text().includes('hunter2'));
  assert.match(t.text(), /password: \*{8}\nWelcome/);
  const t2 = createTranscript();
  t2.write('Password: \r\nsw#\r\n'); // pas d'écho : rien à masquer
  assert.equal(t2.text(), 'Password:\nsw#');
});

test('secrets reconnaissables expurgés', () => {
  const t = createTranscript();
  t.write('export API_KEY=abc123\r\nsnmp community: public\r\n-----BEGIN OPENSSH PRIVATE KEY-----\r\nAAAA\r\n-----END OPENSSH PRIVATE KEY-----\r\n');
  const s = t.text();
  assert.ok(!/abc123|AAAA|public/.test(s), s);
});

test('troncature au-delà de maxBytes', () => {
  const t = createTranscript({ maxBytes: 100 });
  for (let i = 0; i < 50; i++) t.write(`ligne numero ${i}\r\n`);
  assert.equal(t.truncated, true);
  assert.match(t.text(), /tronqué/);
  assert.ok(t.text().length < 400);
});
