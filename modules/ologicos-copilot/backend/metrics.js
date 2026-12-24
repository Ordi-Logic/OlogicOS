// Compteurs de qualité du co-pilote, agrégés par jour (collection `metrics`). Aucun contenu de message ni argument d'outil.
const RETENTION_DAYS = 90;
const KEY = /^[A-Za-z0-9_]{1,80}$/;
const TOOL_ERRORS = ['unknown_instance', 'invalid_call', 'missing_arguments', 'unknown_or_disabled_tool', 'tool_loaded_retry', 'tool_error', 'repeated_call'];

/** Compteurs d'une exécution, déduits de ses `parts`. */
export function countersOf(parts = [], result = null, status = 'done') {
  const c = { runs: 1 };
  const inc = (k, n = 1) => { if (KEY.test(k)) c[k] = (c[k] ?? 0) + n; };
  inc(`status_${status}`);
  for (const p of parts) {
    if (p.type === 'pipeline') {
      for (const s of p.steps) {
        if (s.step === 'intent' && s.status === 'fallback') inc(`fallback_${s.reason}`);
        if (s.step === 'intent' && s.status === 'ok') inc('routed');
        if (s.step === 'extend') inc('extended_tools', s.tools?.length ?? 0);
      }
    } else if (p.type === 'tool') {
      inc('tool_calls');
      if (p.chars > 0 && KEY.test(p.name)) { inc('result_chars', p.chars); inc(`result_chars_${p.name}`, p.chars); } // taille reçue par le modèle
      if (p.status === 'rejected') inc('tool_rejected');
      if (p.status === 'error') {
        const code = TOOL_ERRORS.find((e) => String(p.result ?? '').startsWith(`{"error":"${e}"`));
        inc(`error_${code ?? 'other'}`);
      }
    }
  }
  inc('iterations', result?.iterations ?? 0);
  inc('tokens_in', result?.usage?.in ?? 0);
  inc('tokens_out', result?.usage?.out ?? 0);
  return c;
}

export async function recordMetrics(ctx, counters, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  try {
    await ctx.db.collection('metrics').updateOne({ _id: day }, { $inc: counters, $set: { day, updatedAt: now } }, { upsert: true });
  } catch { /* les métriques ne cassent jamais une exécution */ }
}

export async function readMetrics(ctx, days = 30, now = new Date()) {
  const since = new Date(now.getTime() - days * 86400_000).toISOString().slice(0, 10);
  const rows = await ctx.db.collection('metrics').find({}, { sort: { day: -1 }, limit: RETENTION_DAYS }).toArray();
  const totals = {};
  for (const r of rows) {
    if (r.day < since) continue;
    for (const [k, v] of Object.entries(r)) if (typeof v === 'number') totals[k] = (totals[k] ?? 0) + v;
  }
  return { days, totals };
}
