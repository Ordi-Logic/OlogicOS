// Outils MCP `noInstance` (ctx.instance = null) : cibles fédérées ou fournies en arguments. Erreurs = codes ; aucune valeur de commande dans l'audit.
import { createHash } from 'node:crypto';
import { getManager } from './sessionManager.js';
import { listTargets, resolveTarget, sshTarget } from './targets.js';
import { auditList } from './store.js';
import { checkEndpoint, normAdhoc } from './validate.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

export const listAvailableTargets = (_a, ctx) => guard(async () => ({ targets: await listTargets(ctx) }));

export const getActiveSessions = (args, ctx) => guard(async () => ({
  // Sessions du maître + celles des satellites (lecture seule : vue d'administration, comme `list({})`).
  active: [...(getManager()?.list({}) ?? []), ...(ctx.satellites ? (await ctx.satellites.fanout({ user: { id: 'mcp', role: 'admin' }, path: '/sessions' })).flatMap((r) => r.body?.sessions ?? []) : [])].map(({ sessionId, username, userId, targetName, targetHost, sourceModule, startedAt }) => ({ sessionId, userId, username, targetName, targetHost, sourceModule, startedAt })),
  recent: (await auditList(ctx, { limit: args.limit ?? 20 })).map((d) => ({ sessionId: d.sessionId, userId: d.userId, targetName: d.targetName, targetHost: d.targetHost, sourceModule: d.sourceModule, startedAt: d.startedAt, endedAt: d.endedAt, durationSec: d.durationSec, closeReason: d.closeReason ?? null })),
}));

export const execCommand = (args, ctx) => guard(async () => {
  const target = await resolveTarget(ctx, args.targetId);
  const hash = createHash('sha256').update(args.command).digest('hex').slice(0, 16);
  let outcome = 'ok';
  try {
    const r = await ctx.connectors.ssh.exec(sshTarget(target), args.command, { timeoutMs: (args.timeoutSec ?? 30) * 1000, maxBytes: 256 * 1024 });
    return { targetId: args.targetId, targetName: target.name, exitCode: r.code, stdout: r.stdout, stderr: r.stderr, truncated: r.truncated === true };
  } catch (e) { outcome = e.code ?? 'error'; throw e; } finally {
    try { ctx.events.emit('ssh-bastion.action', { action: 'exec', targetName: target.name, sourceModule: target.sourceModule, commandSha256: hash, outcome, via: 'mcp' }, { severity: 'warning', persist: true }); } catch { /* audit best-effort */ }
  }
});

export const getHostKey = (args, ctx) => guard(async () => {
  const { host, port } = checkEndpoint({ host: args.host, port: args.port, username: 'probe' });
  return { host, port, ...(await ctx.connectors.ssh.hostKey({ host, port })) };
});

// Identifiants en mémoire seulement ; empreinte de clé d'hôte obligatoire (le mot de passe ne part pas vers une clé inconnue).
export const execAdhoc = (args, ctx) => guard(async () => {
  const target = normAdhoc(args);
  const hash = createHash('sha256').update(args.command).digest('hex').slice(0, 16);
  let outcome = 'ok';
  try {
    const r = await ctx.connectors.ssh.exec(sshTarget(target), args.command, { timeoutMs: (args.timeoutSec ?? 30) * 1000, maxBytes: 256 * 1024 });
    return { target: target.name, port: target.port, exitCode: r.code, stdout: r.stdout, stderr: r.stderr, truncated: r.truncated === true };
  } catch (e) { outcome = e.code ?? 'error'; throw e; } finally {
    try { ctx.events.emit('ssh-bastion.action', { action: 'exec-adhoc', targetName: target.name, sourceModule: 'adhoc', commandSha256: hash, outcome, via: 'mcp' }, { severity: 'warning', persist: true }); } catch { /* audit best-effort */ }
  }
});
