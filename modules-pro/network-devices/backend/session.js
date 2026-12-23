// Session CLI unifiée SSH (shell PTY) / Telnet : login, enable, pager, détection d'erreurs CLI.
// Rien de variable n'est envoyé sans validation préalable (voir validate.js) ; les erreurs exposées sont des codes.
import { NetError } from './validate.js';
import { clean } from './drivers/common.js';

const CLI_ERROR = /(^|\n)\s*%\s*(Invalid|Incomplete|Ambiguous|Unrecognized)|Invalid input detected|(^|\n)\s*\^\s*(\n|$)|Command rejected/i;
const PASSWORD = /Password\s*:\s*$/i;
const LOGIN = /(?:user ?name|login)\s*:\s*$/i;
const FAILED = /(authentication failed|access denied|login invalid|incorrect|bad password)/i;
const last = (s) => s.trimEnd().slice(-1);

const locks = new Map();
/** Sérialise les sessions CLI d'un même équipement (une seule à la fois). */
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
 * Ouvre une session CLI prête à l'emploi (login + enable + commandes d'initialisation du driver).
 * Retourne { run(cmd), config(ifaceLine, lines), save(), close(), privileged }.
 */
export async function openCli(cfg, driver, ctx, { signal, timeoutMs = 12_000, commandTimeoutMs = 45_000 } = {}) {
  if (!driver.prompt) throw new NetError('UNSUPPORTED');
  const ssh = cfg.useCliSsh;
  let stage = 'connect'; // dernière étape engagée : renvoyée avec un TIMEOUT pour savoir où le dialogue bloque
  if (ssh && (!cfg.username || !cfg.password)) throw new NetError('AUTH');
  let raw;
  try {
    raw = ssh
    ? await ctx.connectors.ssh.shell({ host: cfg.host, port: cfg.sshPort, username: cfg.username, password: cfg.password, hostKeySha256: cfg.hostKeySha256 }, { dedicated: true }) // certains commutateurs ferment la connexion avec le shell
    : await ctx.connectors.telnet.open({ host: cfg.host, port: cfg.telnetPort });
  } catch (e) { throw e?.code === 'TIMEOUT' ? new NetError('TIMEOUT', { stage }) : e; }
  const to = { timeoutMs }; // login / prompt
  const cmdTo = { timeoutMs: commandTimeoutMs }; // une commande sans pager (terminal datadump) peut être longue : `show power inline` sur 48 ports dépasse 12 s
  const onAbort = () => raw.close();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  const close = () => { signal?.removeEventListener?.('abort', onAbort); raw.close(); };
  const aborted = () => { if (signal?.aborted) throw new NetError('TIMEOUT'); };
  const loginRe = driver.loginPrompt ?? LOGIN;
  const both = new RegExp(`${loginRe.source}|${PASSWORD.source}|${driver.prompt.source}`, 'i');

  try {
    // Login (Telnet toujours ; SSH sur les CLI qui redemandent les identifiants) puis prompt.
    stage = 'login';
    let sent = 0; let r;
    for (;;) {
      r = await raw.expect(both, to);
      const m = r.match.trimEnd();
      if (loginRe.test(m) && !/[>#]\s*$/.test(m)) {
        if (++sent > 3 || !cfg.username) throw new NetError('AUTH');
        raw.writeln(cfg.username); stage = 'password';
      } else if (PASSWORD.test(m) && !/[>#]\s*$/.test(m)) {
        if (++sent > 3 || cfg.password === undefined) throw new NetError('AUTH');
        raw.writeln(cfg.password); stage = 'prompt';
      } else break;
      if (FAILED.test(r.before)) throw new NetError('AUTH');
    }
    if (FAILED.test(r.before) && !driver.prompt.test(r.match)) throw new NetError('AUTH');
    let privileged = last(r.match) === '#';

    const exec = async (cmd, { confirm, allowError = false } = {}) => {
      aborted(); const prevStage = stage; stage = 'command';
      raw.writeln(cmd);
      let out = '';
      const re = new RegExp(`${driver.prompt.source}|${(driver.pager ?? /(?!)/).source}${confirm ? `|${confirm.pattern.source}` : ''}`, 'i');
      for (;;) {
        const x = await raw.expect(re, cmdTo);
        out += x.before;
        if (driver.pager?.test(x.match) && !driver.prompt.test(x.match)) { raw.write(' '); continue; }
        if (confirm?.pattern.test(x.match) && !driver.prompt.test(x.match)) { raw.writeln(confirm.answer); continue; }
        break;
      }
      const ls = clean(out).split('\n');
      if (ls[0]?.trim().endsWith(cmd.trim())) ls.shift();
      const text = ls.join('\n').trim();
      stage = prevStage;
      if (!allowError && CLI_ERROR.test(`\n${text}`)) throw new NetError('CLI_ERROR');
      return text;
    };

    if (!privileged && driver.enable) {
      stage = 'enable';
      raw.writeln('enable');
      const e = await raw.expect(new RegExp(`${PASSWORD.source}|${driver.prompt.source}`, 'i'), to);
      if (PASSWORD.test(e.match.trimEnd())) {
        raw.writeln(cfg.enablePassword ?? '');
        const f = await raw.expect(driver.prompt, to);
        privileged = last(f.match) === '#';
      } else privileged = last(e.match) === '#';
      if (!privileged) throw new NetError('ENABLE');
    }
    stage = 'init';
    for (const c of driver.init ?? []) await exec(c, { allowError: true });

    return {
      privileged, close, run: (c, o) => exec(c, o),
      /** Passe en mode configuration, exécute `lines` (déjà validées/rendues), puis en sort quoi qu'il arrive. */
      async config(ifaceLine, lines) {
        await exec(driver.config.enter);
        try { if (ifaceLine) await exec(ifaceLine); for (const l of lines) await exec(l); }
        finally { await exec(driver.config.exit, { allowError: true }).catch(() => {}); }
      },
    };
  } catch (e) {
    close();
    if (e instanceof NetError) throw e.code === 'TIMEOUT' && !e.details ? new NetError('TIMEOUT', { stage }) : e;
    throw new NetError(e.code ?? 'error', e.code === 'TIMEOUT' ? { stage } : undefined);
  }
}
