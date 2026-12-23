import { streamPost, getJson, sseData, parseArgs, trimSlash } from './common.js';

const authOf = (c) => (c.apiKey ? { type: 'bearer', token: c.apiKey } : undefined);

function toWire(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      out.push({ role: 'assistant', content: m.content || null, tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args ?? {}) } })) });
    } else if (m.role === 'tool') out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    else out.push({ role: m.role, content: m.content ?? '' });
  }
  return out;
}

export const openai = {
  async chat({ ctx, config, system, messages, tools = [], signal, onText, maxTokens, jsonSchema }) {
    const body = {
      model: config.modelName, stream: true, temperature: config.temperature ?? 0.2, messages: toWire(system, messages),
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(jsonSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'routing', schema: jsonSchema } } } : {}),
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    };
    const send = (json) => streamPost(ctx, { ...config, baseUrl: trimSlash(config.baseUrl) }, { path: 'chat/completions', json, auth: authOf(config), signal });
    let res;
    try { res = await send(body); } catch (e) {
      // Serveur « compatible » sans sortie structurée : même requête sans `response_format`.
      if (!jsonSchema || e.code !== 'BAD_REQUEST') throw e;
      const { response_format: _unused, ...plain } = body;
      res = await send(plain);
    }
    let text = ''; let usage = { in: 0, out: 0 }; let stopReason = 'stop';
    const acc = new Map(); // index → { id, name, args }
    for await (const j of sseData(res.lines)) {
      if (j.usage) usage = { in: j.usage.prompt_tokens ?? 0, out: j.usage.completion_tokens ?? 0 };
      const ch = j.choices?.[0];
      if (!ch) continue;
      const d = ch.delta ?? {};
      if (d.content) { text += d.content; onText?.(d.content); }
      for (const t of d.tool_calls ?? []) {
        const i = t.index ?? 0;
        const cur = acc.get(i) ?? { id: null, name: '', args: '' };
        if (t.id) cur.id = t.id;
        if (t.function?.name) cur.name += t.function.name;
        if (t.function?.arguments) cur.args += t.function.arguments;
        acc.set(i, cur);
      }
      if (ch.finish_reason) stopReason = ch.finish_reason;
    }
    const toolCalls = [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([i, t]) => {
      const { args, error } = parseArgs(t.args);
      return { id: t.id ?? `call_${i + 1}`, name: t.name, args, ...(error ? { argsError: true } : {}) };
    });
    return { text, toolCalls, usage, stopReason };
  },

  async listModels(ctx, config) {
    const r = await getJson(ctx, { ...config, baseUrl: trimSlash(config.baseUrl) }, 'models', { auth: authOf(config) });
    if (!r.ok) return { status: r.status, models: null };
    return { status: r.status, models: (r.body?.data ?? []).map((m) => m.id).filter(Boolean) };
  },
  hasModel: (models, name) => models.includes(name),
};
