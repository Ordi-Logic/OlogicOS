import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { ConnectorError, assertHost, assertPort } from './errors.js';

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const OPT_ECHO = 1, OPT_SGA = 3;

const asRegex = (p) => (p instanceof RegExp ? p : new RegExp(String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

/**
 * Connecteur Telnet pour équipements legacy. ATTENTION : protocole en clair (identifiants lisibles sur le réseau).
 * Négociation minimale : accepte ECHO et SUPPRESS-GO-AHEAD côté serveur, refuse toute autre option.
 * target : { host, port=23, connectTimeoutMs?, encoding='utf8' (ou 'latin1') }
 */
export function createTelnetConnector({ defaultTimeoutMs = 10_000, maxBufferBytes = 1024 * 1024 } = {}) {
  const sessions = new Set();
  const pending = new Set(); // connexions en cours : close() doit pouvoir les abandonner

  async function open(target) {
    assertHost(target?.host);
    const port = assertPort(target.port, 23);
    const decoder = new StringDecoder(target.encoding === 'latin1' ? 'latin1' : 'utf8');
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: target.host, port });
      const answered = new Set(); // évite les boucles de négociation
      let buffer = '';
      let closedErr = null;
      let waiter = null;
      let state = 'data'; let cmd = 0; let sbIac = false;
      let pendingCR = false;

      const connectTimer = setTimeout(() => { socket.destroy(); reject(new ConnectorError('TIMEOUT', 'connexion Telnet : délai dépassé')); }, target.connectTimeoutMs ?? defaultTimeoutMs);

      const abandon = () => { clearTimeout(connectTimer); socket.destroy(); reject(new ConnectorError('CLOSED', 'connecteur Telnet fermé')); };
      pending.add(abandon);

      const reply = (c, o) => socket.write(Buffer.from([IAC, c, o]));
      function negotiate(c, o) {
        const k = `${c}:${o}`;
        if (c === WILL) { if (answered.has(k)) return; answered.add(k); reply(o === OPT_ECHO || o === OPT_SGA ? DO : DONT, o); }
        else if (c === DO) { if (answered.has(k)) return; answered.add(k); reply(WONT, o); }
        // DONT / WONT : simple accusé, rien à répondre
      }

      function onData(chunk) {
        const bytes = [];
        for (const b of chunk) {
          switch (state) {
            case 'data':
              if (b === IAC) state = 'iac';
              else if (pendingCR && b === 0) pendingCR = false; // CR NUL = CR
              else { pendingCR = b === 13; bytes.push(b); }
              break;
            case 'iac':
              if (b === IAC) { bytes.push(255); state = 'data'; }
              else if (b === SB) { state = 'sb'; sbIac = false; }
              else if (b >= WILL && b <= DONT) { cmd = b; state = 'opt'; }
              else state = 'data'; // NOP, GA…
              break;
            case 'opt': negotiate(cmd, b); state = 'data'; break;
            case 'sb': // sous-négociation ignorée jusqu'à IAC SE
              if (sbIac && b === SE) state = 'data';
              sbIac = b === IAC;
              break;
          }
        }
        if (bytes.length) {
          buffer += decoder.write(Buffer.from(bytes)); // décodage incrémental : un caractère multi-octets peut être coupé entre deux paquets
          if (buffer.length > maxBufferBytes) { closedErr = new ConnectorError('TOO_LARGE', 'tampon Telnet dépassé'); socket.destroy(); }
          check();
        }
      }

      function check() {
        if (!waiter) return;
        const m = waiter.re.exec(buffer);
        if (m) {
          const end = m.index + m[0].length;
          const output = buffer.slice(0, end);
          buffer = buffer.slice(end);
          const w = waiter; waiter = null; clearTimeout(w.timer);
          w.resolve({ output, before: output.slice(0, output.length - m[0].length), match: m[0] });
        } else if (closedErr) {
          const w = waiter; waiter = null; clearTimeout(w.timer); w.reject(closedErr);
        }
      }

      const session = {
        write: (s) => socket.write(String(s), 'utf8'),
        writeln: (s) => socket.write(`${s}\r\n`, 'utf8'),
        /** Attend que le tampon contienne `pattern` ; consomme jusqu'à la fin du match. */
        expect(pattern, { timeoutMs = defaultTimeoutMs } = {}) {
          if (waiter) throw new ConnectorError('PROTOCOL', 'expect() déjà en attente');
          return new Promise((res, rej) => {
            waiter = {
              re: asRegex(pattern), resolve: res, reject: rej,
              timer: setTimeout(() => { waiter = null; rej(new ConnectorError('TIMEOUT', `Telnet : motif non reçu en ${timeoutMs} ms`)); }, timeoutMs),
            };
            if (closedErr && !asRegex(pattern).test(buffer)) { clearTimeout(waiter.timer); waiter = null; return rej(closedErr); }
            check();
          });
        },
        close() { socket.destroy(); sessions.delete(session); },
      };

      socket.once('connect', () => { pending.delete(abandon); clearTimeout(connectTimer); sessions.add(session); resolve(session); });
      socket.on('data', onData);
      socket.on('error', (e) => {
        closedErr = new ConnectorError(e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' ? 'CONNECT' : 'CLOSED', `Telnet : ${e.code ?? e.message}`, { cause: e });
        clearTimeout(connectTimer);
        if (!sessions.has(session)) reject(closedErr); else check();
      });
      socket.on('close', () => {
        pending.delete(abandon);
        closedErr ??= new ConnectorError('CLOSED', 'connexion Telnet fermée par le pair');
        sessions.delete(session);
        check();
      });
    });
  }

  /**
   * Connexion + login optionnel + liste de commandes. Retourne [{ command, output }].
   * opts : { username?, password?, loginPrompt, passwordPrompt, prompt, pager, failure, commands[], timeoutMs, commandTimeoutMs }
   */
  async function exec(target, opts) {
    const {
      username, password, commands = [], timeoutMs = defaultTimeoutMs, commandTimeoutMs = Math.max(timeoutMs * 10, 60_000),
      loginPrompt = /(?:login|username)\s*:\s*$/i, passwordPrompt = /password\s*:\s*$/i,
      prompt = /[#>$]\s*$/, pager = /--More--|<--- More --->/i, failure = /(incorrect|failed|denied|invalid|bad password)/i,
    } = opts;
    const s = await open(target);
    try {
      const to = { timeoutMs };
      if (username !== undefined) {
        await s.expect(loginPrompt, to);
        s.writeln(username);
        if (password !== undefined) { await s.expect(passwordPrompt, to); s.writeln(password); }
        const r = await s.expect(new RegExp(`${prompt.source}|${failure.source}`, 'i'), to);
        if (failure.test(r.match) && !prompt.test(r.match)) throw new ConnectorError('AUTH', 'authentification Telnet refusée');
      } else {
        await s.expect(prompt, to);
      }
      const results = [];
      for (const command of commands) {
        s.writeln(command);
        let out = '';
        const both = new RegExp(`${prompt.source}|${pager.source}`, 'i');
        // `timeoutMs` borne chaque page ; ceci borne la commande entière, pagination comprise.
        const deadline = Date.now() + commandTimeoutMs;
        for (;;) {
          if (out.length > maxBufferBytes) throw new ConnectorError('TOO_LARGE', 'sortie Telnet dépassée');
          if (Date.now() >= deadline) throw new ConnectorError('TIMEOUT', `Telnet : commande interrompue après ${commandTimeoutMs} ms`);
          const r = await s.expect(both, to);
          if (pager.test(r.match) && !prompt.test(r.match)) { out += r.before; s.write(' '); continue; }
          out += r.before;
          break;
        }
        // Retire l'écho de la commande (première ligne), le début de la ligne de prompt (dernière ligne,
        // le motif de prompt n'en consomme que la fin) et normalise les fins de ligne.
        const lines = out.replaceAll('\r\n', '\n').replaceAll('\r', '').split('\n');
        if (lines[0]?.trim().endsWith(command.trim())) lines.shift();
        lines.pop();
        results.push({ command, output: lines.join('\n').trim() });
      }
      return results;
    } finally {
      s.close();
    }
  }

  return { open, exec, async close() { for (const abandon of [...pending]) abandon(); for (const s of [...sessions]) s.close(); } };
}
