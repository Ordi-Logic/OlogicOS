import { runAgent } from './agent.js';
import { langOf } from './validate.js';
import { loadConfig } from './config.js';

/**
 * ologicos_copilot_ask_diagnostic : diagnostic croisé en LECTURE SEULE pour un agent externe.
 * Aucune diffusion Socket.io, aucune approbation possible : le catalogue est limité aux outils `readOnly`.
 */
export async function askDiagnostic(args, ctx) {
  const config = await loadConfig(ctx, ctx.instance.config);
  // Le diagnostic hérite de la portée de l'appelant (clé MCP ou module) : jamais plus large que la sienne.
  const modules = ctx.principal?.modules;
  const r = await runAgent({
    ctx, instance: ctx.instance, config, userText: String(args.question), language: langOf(args.language),
    actor: { id: 'mcp', role: 'viewer', allowedModules: !modules || modules.includes('*') ? '*' : modules }, mode: 'readonly', signal: ctx.signal,
  });
  if (r.status === 'cancelled') throw new Error('diagnostic annulé (délai MCP dépassé)');
  return { report: r.text, status: r.status, toolsUsed: [...new Set(r.toolsUsed)], iterations: r.iterations };
}
