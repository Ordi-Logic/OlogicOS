import { streamPost, getJson, ndjson, trimSlash } from './common.js';

const authOf = (c) => (c.apiKey ? { type: 'bearer', token: c.apiKey } : undefined);

function toWire(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      out.push({ role: 'assistant', content: m.content ?? '', tool_calls: m.toolCalls.map((t) => ({ function: { name: t.name, arguments: t.args } })) });
    } else if (m.role === 'tool') out.push({ role: 'tool', tool_name: m.name, content: m.content });
    else out.push({ role: m.role, content: m.content ?? '' });
  }
  return out;
}

export const ollama = {
  /** chat → { text, toolCalls:[{id,name,args,argsError?}], usage, stopReason } ; `onText(delta)` à chaque jeton. */
  async chat({ ctx, config, system, messages, tools = [], signal, onText, maxTokens, jsonSchema }) {
    const body = {
      model: config.modelName, stream: true, messages: toWire(system, messages), ...(jsonSchema ? { format: jsonSchema } : {}),
      options: { temperature: config.temperature ?? 0.2, ...(config.contextWindow ? { num_ctx: config.contextWindow } : {}), ...(maxTokens ? { num_predict: maxTokens } : {}) },
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    };
    const res = await streamPost(ctx, { ...config, baseUrl: trimSlash(config.baseUrl) }, { path: 'api/chat', json: body, auth: authOf(config), signal });
    let text = ''; const toolCalls = []; let usage = { in: 0, out: 0 }; let stopReason = 'stop';
    for await (const j of ndjson(res.lines)) {
      const m = j.message ?? {};
      if (m.content) { text += m.content; onText?.(m.content); }
      for (const t of m.tool_calls ?? []) {
        const args = t.function?.arguments;
        toolCalls.push({ id: t.id ?? `call_${toolCalls.length + 1}`, name: t.function?.name, args: args && typeof args === 'object' ? args : {}, ...(typeof args === 'string' ? { argsError: true } : {}) });
      }
      if (j.done) { usage = { in: j.prompt_eval_count ?? 0, out: j.eval_count ?? 0 }; stopReason = j.done_reason ?? 'stop'; }
    }
    return { text, toolCalls, usage, stopReason };
  },

  /** Modèles disponibles : { models: string[] | null }. */
  async listModels(ctx, config) {
    const r = await getJson(ctx, { ...config, baseUrl: trimSlash(config.baseUrl) }, 'api/tags', { auth: authOf(config) });
    if (!r.ok) return { status: r.status, models: null };
    return { status: r.status, models: (r.body?.models ?? []).map((m) => m.name ?? m.model).filter(Boolean) };
  },
  hasModel: (models, name) => models.some((m) => m === name || m === `${name}:latest` || m.replace(/:latest$/, '') === name),
};
