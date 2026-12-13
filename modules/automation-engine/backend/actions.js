import dns from 'node:dns/promises';
import { resolveDeep, resolveString, TemplateError } from './template.js';
import { bound, redact } from './redact.js';
import { isBlockedHost } from './validate.js';

const SEV = { info: 'info', warning: 'warning', critical: 'critical' };
const code = (e) => (e instanceof TemplateError ? e.code : String(e?.code ?? e?.message ?? 'error').slice(0, 200));
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms); t.unref?.();
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('CANCELLED')); }, { once: true });
});

/** Valide les arguments d'un outil contre son inputSchema (sous-ensemble : requis, type, enum, bornes). */
export function checkArgs(schema, args) {
  const errs = [];
  for (const r of schema?.required ?? []) if (args[r] === undefined || args[r] === '') errs.push(`${r}: required`);
  for (const [k, def] of Object.entries(schema?.properties ?? {})) {
    const v = args[k]; if (v === undefined) continue;
    const t = def.type;
    if (t === 'integer' && !Number.isInteger(v)) errs.push(`${k}: integer`);
    else if (t === 'number' && typeof v !== 'number') errs.push(`${k}: number`);
    else if (t === 'string' && typeof v !== 'string') errs.push(`${k}: string`);
    else if (t === 'boolean' && typeof v !== 'boolean') errs.push(`${k}: boolean`);
    else if (def.enum && !def.enum.includes(v)) errs.push(`${k}: enum`);
    else if (typeof v === 'number' && ((def.minimum !== undefined && v < def.minimum) || (def.maximum !== undefined && v > def.maximum))) errs.push(`${k}: range`);
  }
  if (schema?.additionalProperties === false) for (const k of Object.keys(args)) if (!(k in (schema.properties ?? {}))) errs.push(`${k}: unknown`);
  return errs;
}

/**
 * Exécute UNE action. Retourne { status: 'ok'|'error'|'would_run', input, output?, error? } — jamais d'exception
 * (sauf annulation, propagée). `run` = { id, depth, ruleId, signal, dryRun }.
 */
export async function runAction(step, scope, run, ctx) {
  const started = Date.now();
  const done = (r) => ({ ...r, durationMs: Date.now() - started });
  try {
    switch (step.type) {
      case 'delay': {
        if (run.dryRun) return done({ status: 'would_run', input: { seconds: step.seconds } });
        await sleep(step.seconds * 1000, run.signal);
        return done({ status: 'ok', input: { seconds: step.seconds } });
      }
      case 'notification': {
        const title = String(resolveString(step.title, scope)).slice(0, 200);
        const message = String(resolveString(step.message ?? '', scope)).slice(0, 1000);
        const input = { severity: step.severity, title, message };
        if (run.dryRun) return done({ status: 'would_run', input });
        ctx.events.emit('automation-engine.notification', { ruleId: run.ruleId, runId: run.id, title, message }, { severity: SEV[step.severity] ?? 'info', persist: true });
        return done({ status: 'ok', input, output: { delivered: true } });
      }
      case 'mcp_tool': {
        const args = resolveDeep(step.arguments ?? {}, scope);
        const def = run.tools.get(step.toolName);
        if (def?.moduleId !== null) args.instanceId = String(resolveString(step.instanceId ?? '', scope)); // outils du cœur : pas d'instanceId
        if (!def) return done({ status: 'error', input: bound(args, 4000), error: 'TOOL_NOT_FOUND' });
        const problems = checkArgs(def.inputSchema, args);
        if (problems.length) return done({ status: 'error', input: bound(args, 4000), error: `INVALID_ARGUMENTS ${problems.slice(0, 5).join(', ')}` });
        const input = bound(args, 4000);
        if (run.dryRun) return done({ status: 'would_run', input, output: { readOnly: def.readOnly, destructive: def.destructive } });
        const r = await ctx.causality.run({ runId: run.id, depth: run.depth }, () =>
          ctx.mcp.callTool(step.toolName, args, { actor: `rule:${run.ruleId}`, signal: run.signal }));
        if (!r.found) return done({ status: 'error', input, error: 'TOOL_NOT_FOUND' });
        if (r.isError) return done({ status: 'error', input, error: String(redact(r.message)).slice(0, 300) });
        return done({ status: 'ok', input, output: bound(r.value, 16_384), raw: r.value });
      }
      case 'http_webhook': {
        const url = String(resolveString(step.url, scope));
        const parsed = new URL(url);
        if (!/^https?:$/.test(parsed.protocol) || isBlockedHost(parsed.hostname)) return done({ status: 'error', input: { host: parsed.host }, error: 'BLOCKED_HOST' });
        const headers = resolveDeep(step.headers ?? {}, scope);
        const body = step.body === undefined ? undefined : resolveDeep(step.body, scope);
        const input = { method: step.method, host: parsed.host, ...(body !== undefined ? { body: bound(body, 2000) } : {}) };
        if (run.dryRun) return done({ status: 'would_run', input });
        // Anti-rebinding : la résolution DNS est revérifiée juste avant l'appel.
        const addrs = await dns.lookup(parsed.hostname, { all: true }).catch(() => []);
        if (!addrs.length) return done({ status: 'error', input, error: 'CONNECT' });
        if (addrs.some((a) => isBlockedHost(a.address))) return done({ status: 'error', input, error: 'BLOCKED_HOST' });
        const res = await ctx.connectors.rest.request({
          url, method: step.method, headers, ...(body !== undefined && step.method !== 'GET' ? { json: body } : {}),
          timeoutMs: 10_000, maxBytes: 65_536,
        });
        return done({ status: res.ok ? 'ok' : 'error', input, output: { status: res.status }, ...(res.ok ? {} : { error: `HTTP_${res.status}` }) });
      }
      default: return done({ status: 'error', input: {}, error: 'UNKNOWN_STEP_TYPE' });
    }
  } catch (e) {
    if (run.signal?.aborted || e?.message === 'CANCELLED') throw e;
    return done({ status: 'error', input: {}, error: code(e) });
  }
}
