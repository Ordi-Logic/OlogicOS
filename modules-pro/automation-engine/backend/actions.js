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
      case 'notify':
      case 'send_email':
      case 'store_file': {
        const integ = ctx.integrations;
        const instanceId = String(resolveString(step.instanceId ?? '', scope)) || undefined;
        let input; let call;
        if (step.type === 'notify') {
          const title = String(resolveString(step.title, scope)).slice(0, 200); const message = String(resolveString(step.message ?? '', scope)).slice(0, 2000);
          input = { instanceId: instanceId ?? 'default', severity: step.severity, title, message };
          call = () => integ.notify({ instanceId, severity: SEV[step.severity] ?? 'info', title, message, fields: [{ name: 'rule', value: String(run.ruleId).slice(0, 64), inline: true }] });
        } else if (step.type === 'send_email') {
          const to = String(resolveString(step.to ?? '', scope)).slice(0, 500); const subject = String(resolveString(step.subject, scope)).slice(0, 200).replace(/[\r\n]+/g, ' '); const body = String(resolveString(step.body ?? '', scope)).slice(0, 5000);
          input = { instanceId: instanceId ?? 'default', to: to || 'default', subject };
          call = () => integ.email.send({ instanceId, to: to || undefined, subject, hud: { title: subject, message: body, severity: SEV[step.severity] ?? 'info' } });
        } else {
          const filename = String(resolveString(step.filename, scope)).slice(0, 200); const folder = String(resolveString(step.path ?? '', scope)).slice(0, 200);
          const content = Buffer.from(String(resolveString(step.content ?? '', scope)));
          input = { instanceId: instanceId ?? 'default', path: folder, filename, bytes: content.length };
          if (content.length > 1024 * 1024) return done({ status: 'error', input, error: 'TOO_LARGE' });
          call = async () => {
            try { const r = await integ.storage.upload({ instanceId, path: folder, filename, bufferOrStream: content, contentType: step.contentType, metadata: { rule: String(run.ruleId).slice(0, 64), run: String(run.id).slice(0, 64) } }); return { ok: true, ...r }; }
            catch (e) { return { ok: false, code: String(e?.code ?? 'FAILED').slice(0, 40) }; }
          };
        }
        if (run.dryRun) return done({ status: 'would_run', input });
        if (!integ) return done({ status: 'error', input, error: 'INTEGRATIONS_UNAVAILABLE' });
        const r = await call();
        return r.ok ? done({ status: 'ok', input, output: step.type === 'store_file' ? { path: r.path, id: r.id, size: r.size } : { delivered: true } }) : done({ status: 'error', input, error: String(r.code ?? 'FAILED') });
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
      case 'generate_report': {
        const input = { instanceId: String(resolveString(step.instanceId ?? '', scope)), templateId: step.templateId, periodDays: step.periodDays ?? 7, includeAiSummary: step.includeAiSummary === true, deliver: step.deliver === true };
        if (run.dryRun) return done({ status: 'would_run', input });
        if (!run.tools.has('report_builder_generate')) return done({ status: 'error', input, error: 'REPORT_BUILDER_UNAVAILABLE' });
        const r = await ctx.causality.run({ runId: run.id, depth: run.depth }, () =>
          ctx.mcp.callTool('report_builder_generate', input, { actor: `rule:${run.ruleId}`, signal: run.signal }));
        if (!r.found) return done({ status: 'error', input, error: 'REPORT_BUILDER_UNAVAILABLE' });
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
