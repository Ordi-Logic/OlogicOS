import { StringDecoder } from 'node:string_decoder';

// Journal d'audit texte : le flux brut du PTY est réduit à du texte lisible (ANSI/OSC retirés, \r et backspace appliqués),
// les saisies après un prompt de mot de passe sont masquées et les secrets reconnaissables expurgés.
const PROMPT = /(pass(word|phrase)?|mot de passe|passcode)[^\n]*:\s*$/i;
const MASK = '********';
const KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const KV = /\b(password|passwd|secret|token|api[_-]?key|community)([ \t]*[=:][ \t]*)[^\s]+/gi;

export function redactText(s) {
  return s.replace(KEY_BLOCK, '[clé privée masquée]').replace(KV, `$1$2${MASK}`);
}

/** Machine à états : ne mémorise que le texte déjà « rendu », jamais le flux brut. */
export function createTranscript({ maxBytes = 1024 * 1024 } = {}) {
  const dec = new StringDecoder('utf8');
  const lines = [];
  let cur = []; let col = 0; let bytes = 0; let truncated = false;
  let st = 'n'; let param = ''; let skip = 0; let promptEnd = -1;

  const commit = () => {
    let line = cur.join('');
    if (promptEnd >= 0) { line = line.slice(0, promptEnd) + (line.length > promptEnd ? MASK : ''); promptEnd = -1; }
    line = line.trimEnd();
    if (!truncated) {
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > maxBytes) { truncated = true; lines.push('[…transcript tronqué]'); } else lines.push(line);
    }
    cur = []; col = 0;
  };
  const put = (ch) => { while (cur.length < col) cur.push(' '); cur[col++] = ch; if (promptEnd >= 0 && col <= promptEnd) promptEnd = -1; };
  const csiEnd = (final) => {
    const n = parseInt(param, 10);
    if (final === 'K' && (param === '' || param === '0')) cur.length = Math.min(cur.length, col);
    else if (final === 'K' && (param === '2' || param === '1')) { cur = []; col = 0; }
    else if (final === 'C') col += Number.isFinite(n) && n > 0 ? n : 1;
    else if (final === 'D') col = Math.max(0, col - (Number.isFinite(n) && n > 0 ? n : 1));
    else if (final === 'G') col = Math.max(0, (Number.isFinite(n) && n > 0 ? n : 1) - 1);
    else if (final === 'P') cur.splice(col, Number.isFinite(n) && n > 0 ? n : 1);
  };
  const step = (ch) => {
    const c = ch.codePointAt(0);
    if (skip) { skip--; return; }
    switch (st) {
      case 'e': // après ESC
        if (ch === '[') { st = 'c'; param = ''; } else if (ch === ']') st = 'o';
        else if ('PX^_'.includes(ch)) st = 's';
        else if ('()*+'.includes(ch)) { st = 'n'; skip = 1; } else st = 'n';
        return;
      case 'c': // CSI : paramètres 0x20–0x3f, final 0x40–0x7e
        if (c >= 0x40 && c <= 0x7e) { csiEnd(ch); st = 'n'; } else param += ch;
        return;
      case 'o': case 's': // OSC / DCS : fin par BEL ou ESC \
        if (ch === '\x07') st = 'n'; else if (ch === '\x1b') st = st === 'o' ? 'oe' : 'se';
        return;
      case 'oe': case 'se': st = ch === '\\' ? 'n' : (st === 'oe' ? 'o' : 's'); return;
      default:
    }
    if (ch === '\x1b') { st = 'e'; return; }
    if (ch === '\n') { commit(); return; }
    if (ch === '\r') { col = 0; return; }
    if (ch === '\b') { col = Math.max(0, col - 1); return; }
    if (ch === '\t') { do put(' '); while (col % 8); return; }
    if (c < 0x20 || c === 0x7f) return;
    put(ch);
  };

  return {
    /** Ajoute un fragment de sortie du PTY (Buffer ou string). */
    write(chunk) {
      if (truncated) return;
      const text = typeof chunk === 'string' ? chunk : dec.write(chunk);
      for (const ch of text) step(ch);
      // Prompt de mot de passe en attente (fin de tampon) : la suite de la ligne est masquée à la validation.
      if (promptEnd < 0 && st === 'n') { const l = cur.join(''); if (PROMPT.test(l)) promptEnd = l.length; }
    },
    /** Texte final (la ligne en cours est incluse), secrets expurgés. */
    text() {
      const tail = cur.join('').trimEnd();
      const all = tail ? [...lines, promptEnd >= 0 ? tail.slice(0, promptEnd) : tail] : lines;
      return redactText(all.join('\n')).replace(/\n+$/, '');
    },
    get truncated() { return truncated; },
  };
}
