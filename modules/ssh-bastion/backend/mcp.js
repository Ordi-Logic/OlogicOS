// Outils MCP : ctx.instance = instance Bastion (résolue par le cœur). Erreurs = codes ; aucune valeur de commande dans l'audit.
import { createHash } from 'node:crypto';
import { getManager } from './sessionManager.js';
import { listTargets, resolveTarget, sshTarget } from './targets.js';
import { auditList } from './store.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

export const listAvailableTargets = (_a, ctx) => guard(async () => ({ targets: await listTargets(ctx) }));

export const getActiveSessions = (args, ctx) => guard(async () => ({
  active: (getManager()?.list({}) ?? []).map(({ sessionId, username, userId, targetName, targetHost, sourceModule, startedAt }) => ({ sessionId, userId, username, targetName, targetHost, sourceModule, startedAt })),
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
    try { ctx.events.emit('ssh-bastion.action', { action: 'exec', targetName: target.name, sourceModule: target.sourceModule, commandSha256: hash, outcome, via: 'mcp' }, { instanceId: ctx.instance.id, severity: 'warning', persist: true }); } catch { /* audit best-effort */ }
  }
});
