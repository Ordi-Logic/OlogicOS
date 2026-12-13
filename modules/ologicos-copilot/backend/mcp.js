import { runAgent } from './agent.js';
import { normalizeConfig, langOf } from './validate.js';

/**
 * ologicos_copilot_ask_diagnostic : diagnostic croisé en LECTURE SEULE pour un agent externe.
 * Aucune diffusion Socket.io, aucune approbation possible : le catalogue est limité aux outils `readOnly`.
 */
export async function askDiagnostic(args, ctx) {
  const config = normalizeConfig(ctx.instance.config);
  const r = await runAgent({
    ctx, instance: ctx.instance, config, userText: String(args.question), language: langOf(args.language),
    actor: { id: 'mcp', role: 'viewer' }, mode: 'readonly', signal: ctx.signal,
  });
  if (r.status === 'cancelled') throw new Error('diagnostic annulé (délai MCP dépassé)');
  return { report: r.text, status: r.status, toolsUsed: [...new Set(r.toolsUsed)], iterations: r.iterations };
}
