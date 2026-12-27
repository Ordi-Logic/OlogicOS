import { streamPost, getJson, sseData, parseArgs, trimSlash } from './common.js';
import { VOLATILE_MARK } from '../prompt.js';

const CACHE = { type: 'ephemeral' };
/** Partie stable du prompt marquée pour le cache ; la partie variable (date, trace) la suit. */
function systemBlocks(system) {
  const i = String(system ?? '').lastIndexOf(VOLATILE_MARK);
  if (i <= 0) return system;
  return [{ type: 'text', text: system.slice(0, i), cache_control: CACHE }, { type: 'text', text: system.slice(i) }];
}

const VERSION = '2023-06-01';
const authOf = (c) => ({ type: 'header', name: 'x-api-key', value: c.apiKey ?? '' });
const headers = { 'anthropic-version': VERSION };
// `https://api.anthropic.com/v1` et `https://api.anthropic.com` désignent la même API.
const rootOf = (c) => ({ ...c, baseUrl: trimSlash(c.baseUrl).replace(/\/v1$/, '') });

/** Messages internes → blocs Anthropic (les résultats d'outils consécutifs forment UN message `user`). */
function toWire(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'assistant') {
      const content = [];
      if (m.content) content.push({ type: 'text', text: m.content });
      for (const t of m.toolCalls ?? []) content.push({ type: 'tool_use', id: t.id, name: t.name, input: t.args ?? {} });
      out.push({ role: 'assistant', content: content.length ? content : [{ type: 'text', text: '…' }] });
    } else if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content };
      const last = out[out.length - 1];
      if (last?.role === 'user' && Array.isArray(last.content) && last.content.every((b) => b.type === 'tool_result')) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    } else out.push({ role: 'user', content: [{ type: 'text', text: m.content ?? '' }] });
  }
  return out;
}

/** Point de cache sur le dernier bloc : l'itération suivante de la boucle d'outils relit les messages au tarif du cache. */
function withCachePoint(wire) {
  const blocks = wire.at(-1)?.content;
  if (blocks?.length) blocks[blocks.length - 1] = { ...blocks.at(-1), cache_control: CACHE };
  return wire;
}

export const anthropic = {
  async chat({ ctx, config, system, messages, tools = [], signal, onText, maxTokens, jsonSchema }) {
    const body = {
      model: config.modelName, stream: true, max_tokens: maxTokens ?? 4096, temperature: config.temperature ?? 0.2,
      system: systemBlocks(system), messages: tools.length && !jsonSchema ? withCachePoint(toWire(messages)) : toWire(messages),
      ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters, ...(tools.length > 1 && t === tools[tools.length - 1] ? { cache_control: CACHE } : {}) })) } : {}),
    };
    // Sortie structurée : un outil unique imposé, dont les arguments sont la réponse.
    if (jsonSchema) Object.assign(body, { tools: [{ name: 'answer', description: 'Give the answer', input_schema: jsonSchema }], tool_choice: { type: 'tool', name: 'answer' } });
    const res = await streamPost(ctx, rootOf(config), { path: 'v1/messages', json: body, headers, auth: authOf(config), signal });
    let text = ''; let usage = { in: 0, out: 0 }; let stopReason = 'stop';
    const blocks = new Map(); // index → { id, name, json }
    for await (const j of sseData(res.lines)) {
      switch (j.type) {
        case 'message_start': usage.in = (j.message?.usage?.input_tokens ?? 0) + (j.message?.usage?.cache_read_input_tokens ?? 0) + (j.message?.usage?.cache_creation_input_tokens ?? 0); break;
        case 'content_block_start':
          if (j.content_block?.type === 'tool_use') blocks.set(j.index, { id: j.content_block.id, name: j.content_block.name, json: '' });
          break;
        case 'content_block_delta':
          if (j.delta?.type === 'text_delta' && j.delta.text) { text += j.delta.text; onText?.(j.delta.text); }
          else if (j.delta?.type === 'input_json_delta') { const b = blocks.get(j.index); if (b) b.json += j.delta.partial_json ?? ''; }
          break;
        case 'message_delta':
          if (j.delta?.stop_reason) stopReason = j.delta.stop_reason;
          if (j.usage?.output_tokens !== undefined) usage.out = j.usage.output_tokens;
          break;
        default: break;
      }
    }
    const toolCalls = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => {
      const { args, error } = parseArgs(b.json);
      return { id: b.id, name: b.name, args, ...(error ? { argsError: true } : {}) };
    });
    if (jsonSchema && toolCalls[0]) return { text: JSON.stringify(toolCalls[0].args), toolCalls: [], usage, stopReason };
    return { text, toolCalls, usage, stopReason };
  },

  async listModels(ctx, config) {
    const r = await getJson(ctx, rootOf(config), 'v1/models', { headers, auth: authOf(config) });
    if (!r.ok) return { status: r.status, models: null };
    return { status: r.status, models: (r.body?.data ?? []).map((m) => m.id).filter(Boolean) };
  },
  hasModel: (models, name) => models.includes(name),
};
