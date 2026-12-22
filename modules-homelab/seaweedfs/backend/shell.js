// Exécution de `weed shell` via SSH (hôte natif ou conteneur Docker). Les lignes de commande ne sont jamais
// issues d'une saisie brute : elles sont construites par ops.js à partir d'arguments validés ; ici on refuse
// en plus tout caractère de contrôle. La commande SSH est fixe ; les lignes passent par stdin.
import { SwError } from './config.js';

const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const SAFE_LINE = /^[\x20-\x7e]{1,600}$/;

export async function resolveTarget(ctx, id) {
  if (!id || !ctx.federation) throw new SwError('NO_SSH_TARGET', 409);
  try { return await ctx.federation.resolve(id); } catch { throw new SwError('NO_SSH_TARGET', 409); }
}

export const toSshTarget = (t) => ({ host: t.host, port: t.port, username: t.username, password: t.password, privateKey: t.privateKey, hostKeySha256: t.hostKeySha256 });

/** Préfixe sudo : mot de passe par stdin uniquement, jamais dans argv. */
export function sudoParts(t, useSudo) {
  if (!useSudo || t.username === 'root') return { prefix: '', pre: '' };
  if (t.secondaryPassword || t.password) return { prefix: "sudo -S -p '' ", pre: `${t.secondaryPassword || t.password}\n` };
  return { prefix: 'sudo -n ', pre: '' };
}

export function shellCommand(cfg) {
  const m = `-master=${q(cfg.masterAddr)}`;
  return cfg.deployMode === 'docker'
    ? (s) => `${s}docker exec -i ${q(cfg.containerName)} weed shell ${m}`
    : (s) => `${s}${q(cfg.weedPath)} shell ${m}`;
}

export const scrub = (text, secrets) => secrets.filter(Boolean).reduce((t, s) => String(t).split(s).join('********'), String(text ?? ''));

/** Exécute des lignes de commandes weed shell ; retourne la sortie (secrets masqués). */
export async function weedShell(ctx, cfg, lines, { timeoutMs = 60_000, secrets = [] } = {}) {
  if (cfg.deployMode === 'external') throw new SwError('SHELL_UNAVAILABLE', 409);
  if (!lines.length || lines.some((l) => !SAFE_LINE.test(l))) throw new SwError('INVALID_INPUT', 400);
  const t = await resolveTarget(ctx, cfg.sshTarget);
  const { prefix, pre } = sudoParts(t, cfg.useSudo);
  const cmd = shellCommand(cfg)(prefix);
  let r;
  try { r = await ctx.connectors.ssh.exec(toSshTarget(t), cmd, { timeoutMs, stdin: `${pre}${lines.join('\n')}\nexit\n` }); }
  catch { throw new SwError('SSH_UNREACHABLE', 502); }
  const out = scrub(`${r.stdout}\n${r.stderr}`, [...secrets, t.password, t.secondaryPassword]);
  if (r.code !== 0 && /sudo|password is required/i.test(out)) throw new SwError('SUDO_REQUIRED', 409);
  if (r.code !== 0) throw new SwError('SHELL_FAILED', 502);
  return out;
}

/** Les commandes weed shell n'ont pas de code retour fiable : repère les erreurs usuelles. */
export function assertShellOk(out) {
  if (/(^|\n)\s*(error|failed|unknown command)|\bnot found\b|\bpermission denied\b/i.test(out)) throw new SwError('SHELL_FAILED', 502);
  return out;
}
