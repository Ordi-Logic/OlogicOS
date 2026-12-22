// Outils MCP du module `printers`. `ctx.instance` est résolu par le cœur ; les erreurs sont des codes (jamais de secret ni de message brut).
import { collect, snapshotOf, activeAlerts, DEFAULT_LOW_PCT } from './collect.js';
import { createPrintService } from './printService.js';
import { loadAllLatest } from './state.js';
import { PrinterError } from './common.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e instanceof PrinterError ? e.code : (e?.code && /^[A-Za-z_]{2,32}$/.test(e.code) ? e.code : 'error')); } };

/** Vue publique d'un instantané (sans secret ni détail brut). */
export function publicView(instanceId, s, staleMs = 600_000) {
  return {
    instanceId, name: s.name, host: s.host, location: s.location || null, model: s.model || null, serial: s.serial ?? null, protocol: s.protocolLabel ?? null,
    status: s.status, state: s.state, printerState: s.printerState ?? null, errors: s.errors ?? [], lcd: s.lcd ?? [], pageCount: s.pageCount ?? null,
    printEnabled: s.printEnabled !== false, stale: Date.now() - s.ts > Math.max(staleMs, (s.pollingIntervalSec ?? 120) * 3000), lastSeenAt: s.ts,
    supplies: (s.supplies ?? []).map((x) => ({ kind: x.kind, color: x.color, description: x.description, pct: x.pct, state: x.state, receptacle: x.receptacle === true })),
    trays: (s.trays ?? []).map((t) => ({ name: t.name, media: t.media || null, pct: t.pct, empty: t.empty === true })),
  };
}

async function all(ctx) {
  await collect(ctx.instance, ctx, { force: false }).catch(() => null);
  const by = await loadAllLatest(ctx);
  const own = await snapshotOf(ctx.instance, ctx, { maxAgeMs: 120_000 }).catch(() => null);
  if (own) by.set(String(ctx.instance.id), own);
  return [...by.entries()].filter(([, s]) => s.enabled !== false).map(([id, s]) => ({ id, s }));
}

export const getStatus = (_a, ctx) => guard(async () => {
  const list = await all(ctx);
  return { printers: list.map(({ id, s }) => publicView(id, s)), count: list.length };
});

/** Imprimantes à traiter : consommable sous le seuil, bourrage, bac vide, capot ouvert/maintenance, hors ligne. */
export const checkSupplies = (args, ctx) => guard(async () => {
  const list = await all(ctx);
  const out = [];
  for (const { id, s } of list) {
    const low = Number.isFinite(args.thresholdPct) ? args.thresholdPct : (s.lowPct ?? DEFAULT_LOW_PCT);
    const alerts = [...activeAlerts(s, low).entries()].map(([key, a]) => ({ key, severity: a.severity, ...(a.detail ?? {}) }));
    if (!alerts.length) continue;
    out.push({ ...publicView(id, s), thresholdPct: low, issues: alerts });
  }
  return { thresholdPct: Number.isFinite(args.thresholdPct) ? args.thresholdPct : null, attention: out, checked: list.length };
});

/** Soumission interne (appelée par report-builder et printers_print_report) : PDF en base64, jamais exposé à un LLM. */
export const submitDocument = (args, ctx) => guard(async () => {
  const buf = Buffer.from(String(args.pdfBase64 ?? ''), 'base64');
  const r = await createPrintService(ctx).printDocument({
    instanceId: ctx.instance.id, pdfBuffer: buf, jobName: args.jobName, copies: args.copies, duplex: args.duplex, mediaSize: args.mediaSize, colorMode: args.colorMode,
    source: args.source === 'report' || args.source === 'copilot' || args.source === 'schedule' ? args.source : 'api', actor: args.actor,
  });
  return r;
});

/** Impression d'un rapport demandée par le Co-Pilote : délègue le rendu PDF à report-builder (seul propriétaire du moteur de rapport). */
export const printReport = (args, ctx) => guard(async () => {
  if (!ctx.mcp) throw new PrinterError('UNAVAILABLE');
  if (!args.reportTemplateId === !args.archiveId) throw new PrinterError('invalid_input'); // exactement un des deux
  const list = await ctx.mcp.callTool('ologicos_list_instances', { moduleId: 'report-builder' }, { actor: 'print-report', readOnly: true });
  const rb = (list?.value?.instances ?? list?.value ?? []).find?.((i) => i.enabled !== false);
  const rbId = rb?.instanceId ?? rb?.id;
  if (!rbId) throw new PrinterError('REPORT_BUILDER_UNAVAILABLE');
  const r = await ctx.mcp.callTool('report_builder_print_archive', {
    instanceId: rbId, printerInstanceId: ctx.instance.id, ...(args.archiveId ? { archiveId: args.archiveId } : { templateId: args.reportTemplateId }),
    ...(args.copies !== undefined ? { copies: args.copies } : {}), ...(args.duplex !== undefined ? { duplex: args.duplex } : {}), ...(args.colorMode ? { colorMode: args.colorMode } : {}), source: 'copilot',
  }, {
    // Portée de l'appelant relayée : report-builder ne lira que les modules que CET appelant peut lire.
    actor: 'print-report', readOnly: false,
    modules: !ctx.principal || ctx.principal.modules.includes('*') ? ['*'] : [...new Set(['report-builder', ...ctx.principal.modules])],
  });
  if (!r?.found || r.isError) throw new PrinterError('REPORT_PRINT_FAILED');
  return r.value;
});
