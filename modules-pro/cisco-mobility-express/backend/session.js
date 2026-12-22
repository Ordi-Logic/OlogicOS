// Session CLI AireOS (Mobility Express) sur un shell SSH PTY : login interactif `User:` / `Password:`,
// désactivation de la pagination, prompt `(Cisco Controller) >`, confirmations `(y/n)` en liste blanche.
// Rien de variable n'est envoyé sans validation préalable (voir validate.js) ; les erreurs exposées sont des codes.
import { CmeError } from './validate.js';
import { clean } from './parsers.js';

const PROMPT = /\([^()\r\n]{1,64}\)\s*>\s*$/;
const LOGIN = /(?:user ?name|user|login)\s*:\s*$/i;
const PASSWORD = /password\s*:\s*$/i;
const PAGER = /--More--(?: or \(q\)uit)?\s*$/i;
const YN = /\(y\/n\)\s*:?\s*$|\[y\/n\]\s*:?\s*$/i;
const FAILED = /(authentication failed|access denied|login (?:incorrect|failed|invalid)|incorrect (?:user|password)|invalid (?:user|password))/i;
const CLI_ERROR_SHOW = /(^|\n)\s*Incorrect (input|usage)/i;
const CLI_ERROR_CONFIG = /(^|\n)\s*(Incorrect (input|usage)|Request failed|Error:|.*does not exist|.*not found|Unable to)/i;
// Seules commandes autorisées à répondre « y » à une confirmation : redémarrage d'un AP et sauvegarde de la configuration.
const CONFIRMABLE = [/^config ap reset [A-Za-z0-9][A-Za-z0-9._-]{0,31}$/, /^save config$/];

const locks = new Map();
/** Sérialise les sessions CLI d'un même contrôleur (le shell AireOS ne tolère pas bien la concurrence). */
export async function withHostLock(key, fn) {
  const prev = locks.get(key) ?? Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const chain = prev.then(() => mine);
  locks.set(key, chain);
  await prev.catch(() => {});
  try { return await fn(); } finally { release(); if (locks.get(key) === chain) locks.delete(key); }
}

/**
 * Ouvre une session CLI prête à l'emploi (login + `config paging disable`).
 * Retourne { run(cmd, { confirm, allowError }), close() }.
 */
export async function openAireos(cfg, ctx, { signal, timeoutMs = 15_000 } = {}) {
  if (!cfg.username || !cfg.password) throw new CmeError('AUTH');
  const raw = await ctx.connectors.ssh.shell({ host: cfg.host, port: cfg.sshPort, username: cfg.username, password: cfg.password, hostKeySha256: cfg.hostKeySha256 });
  const to = { timeoutMs };
  const onAbort = () => raw.close();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  const close = () => { signal?.removeEventListener?.('abort', onAbort); raw.close(); };
  const aborted = () => { if (signal?.aborted) throw new CmeError('TIMEOUT'); };

  const exec = async (cmd, { confirm = false, allowError = false } = {}) => {
    aborted();
    if (/[\r\n\0]/.test(cmd)) throw new CmeError('invalid_input');
    if (confirm && !CONFIRMABLE.some((re) => re.test(cmd))) throw new CmeError('invalid_input');
    raw.writeln(cmd);
    const re = new RegExp(`${PROMPT.source}|${PAGER.source}${confirm ? `|${YN.source}` : ''}`, 'i');
    let out = ''; let answered = false;
    for (;;) {
      const x = await raw.expect(re, to);
      out += x.before;
      const m = x.match.trimEnd();
      if (PAGER.test(m)) { raw.write(' '); continue; }
      if (confirm && YN.test(m) && !PROMPT.test(m)) {
        if (answered) throw new CmeError('CLI_ERROR'); // une seule confirmation attendue par commande
        answered = true; raw.writeln('y'); continue;
      }
      break;
    }
    const ls = clean(out).split('\n');
    if (ls[0]?.trim().endsWith(cmd.trim())) ls.shift();
    const text = ls.join('\n').trim();
    if (!allowError && (cmd.startsWith('show') ? CLI_ERROR_SHOW : CLI_ERROR_CONFIG).test(`\n${text}`)) throw new CmeError('CLI_ERROR');
    return text;
  };

  try {
    const both = new RegExp(`${LOGIN.source}|${PASSWORD.source}|${PROMPT.source}`, 'i');
    let sent = 0;
    for (;;) {
      const r = await raw.expect(both, to);
      const m = r.match.trimEnd();
      if (PROMPT.test(m) && !LOGIN.test(m) && !PASSWORD.test(m)) { if (FAILED.test(r.before) && sent) throw new CmeError('AUTH'); break; }
      if (FAILED.test(r.before) || ++sent > 4) throw new CmeError('AUTH');
      if (PASSWORD.test(m)) raw.writeln(cfg.password); else raw.writeln(cfg.username);
    }
    await exec('config paging disable', { allowError: true });
    return { run: exec, close };
  } catch (e) {
    close();
    if (signal?.aborted) throw new CmeError('TIMEOUT');
    if (e instanceof CmeError) throw e;
    throw new CmeError(e?.code ?? 'error');
  }
}

/** Verrou par contrôleur + ouverture + fermeture garantie. */
export function withSession(cfg, ctx, signal, fn) {
  return withHostLock(`${cfg.host}:${cfg.sshPort}`, async () => {
    const s = await openAireos(cfg, ctx, { signal });
    try { return await fn(s); } catch (e) { if (e instanceof CmeError) throw e; throw new CmeError(signal?.aborted ? 'TIMEOUT' : (e?.code ?? 'error')); } finally { s.close(); }
  });
}
