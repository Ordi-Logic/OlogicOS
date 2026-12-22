// Exécution distante via ctx.connectors.ssh : cible reconstruite à chaque appel, sudo sans fuite du mot de passe.
//  - le mot de passe sudo ne passe QUE par stdin (`sudo -S -p ''`), jamais dans argv (donc absent de `ps` et des logs) ;
//  - le script est transmis en argument de `sh -c` (shellQuote) : stdin reste libre pour le mot de passe ;
//  - les erreurs exposées sont des codes (SUDO_REQUIRED, SUDO_DENIED, ConnectorError.code…).
import { LhmError } from './validate.js';

const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

export function targetOf(cfg) {
  return { host: cfg.host, port: cfg.sshPort, username: cfg.username, password: cfg.password, privateKey: cfg.privateKey, hostKeySha256: cfg.hostKeySha256 };
}

/** Classe la sortie d'erreur de sudo en code, sans jamais renvoyer le texte brut. */
export function sudoCode(stderr = '') {
  if (/a password is required|no tty present|a terminal is required|askpass/i.test(stderr)) return 'SUDO_REQUIRED';
  if (/incorrect password|sorry, try again|authentication failure/i.test(stderr)) return 'SUDO_DENIED';
  if (/not in the sudoers|may not run sudo|is not allowed to (?:execute|run)|not allowed to run sudo/i.test(stderr)) return 'SUDO_DENIED';
  if (/sudo: (?:command )?not found|sudo: .*not found/i.test(stderr)) return 'SUDO_MISSING';
  return null;
}

/**
 * Exécute `script` (sh POSIX) sur l'hôte. Retourne { code, stdout, stderr, truncated }.
 * opts : sudo (bool), env ({K:V} validées par l'appelant), timeoutMs, maxBytes, onData(chunk, stream).
 * Avec sudo : lève LhmError(SUDO_*) si sudo refuse (le script n'a alors pas été exécuté).
 */
export async function run(ctx, cfg, script, { sudo = false, env = {}, timeoutMs = 30_000, maxBytes, onData } = {}) {
  const envArgs = ['LC_ALL=C', ...Object.entries(env).map(([k, v]) => `${k}=${v}`)].map(q).join(' ');
  const inner = `env ${envArgs} sh -c ${q(script)}`;
  const useSudo = sudo && cfg.username !== 'root';
  let command = inner;
  let stdin;
  if (useSudo) {
    if (cfg.sudoPassword) { command = `sudo -S -p '' -k -- ${inner}`; stdin = `${cfg.sudoPassword}\n`; } // mot de passe : stdin uniquement
    else command = `sudo -n -- ${inner}`;
  }
  const scrub = cfg.sudoPassword && onData ? (t) => t.split(cfg.sudoPassword).join('********') : (t) => t;
  const opts = { timeoutMs, stdin, ...(maxBytes ? { maxBytes } : {}), ...(onData ? { onData: (t, w) => onData(scrub(t), w) } : {}) };
  const r = await ctx.connectors.ssh.exec(targetOf(cfg), command, opts);
  if (useSudo && r.code !== 0) {
    const c = sudoCode(r.stderr);
    if (c) throw new LhmError(c);
  }
  return { ...r, stderr: cfg.sudoPassword ? r.stderr.split(cfg.sudoPassword).join('********') : r.stderr };
}

/** Motifs indiquant un manque de droits (pour retenter avec sudo). */
export const PERM = /insufficient permissions|permission denied|not seeing messages from other users|must be root|are you root/i;
