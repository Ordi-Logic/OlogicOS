// « Forensic Context Snapshot » : objet `diagnostics` attaché à chaque incident à sa création.
//  - `buildDiagnostics` : pur et synchrone (aucune E/S) → l'ingestion n'est jamais ralentie ; les données topologiques
//    déjà obtenues par l'ingestion (borne PROBE_TIMEOUT_MS) sont simplement reprises.
//  - `createTriage` : pré-diagnostic IA optionnel, asynchrone, hors file d'ingestion, jamais bloquant.
import { normalizePayload, metricState, bound, redact } from './normalize.js';
import { inferTarget, inferMetrics, inferRaw } from './probes.js';
import { PROBE_TIMEOUT_MS } from './correlate.js';

export const TRIAGE_TOOL = 'ologicos_copilot_ask_diagnostic';
export const TRIAGE_TIMEOUT_MS = 120_000;
const FQDN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

/** Course contre un délai : résout `fallback` si l'opération dépasse `ms` ou échoue (jamais d'exception). */
export async function withTimeout(promise, ms = PROBE_TIMEOUT_MS, fallback = null) {
  let timer;
  try { return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); })]); } catch { return fallback; } finally { clearTimeout(timer); }
}

const pick = (...vals) => vals.find((v) => v != null && v !== '') ?? null;

/**
 * ev = enveloppe du bus, c = classification, inc = incident en cours de création (sourceModule…, severity),
 * upstream = dépendances amont déjà résolues ([{ name, ips, status, sources }]) ou null si indisponible.
 */
export function buildDiagnostics({ ev, c, inc, upstream = [], now = Date.now() }) {
  const std = normalizePayload(ev.payload);
  const inferred = inferTarget(ev.type, ev.payload, inc.sourceHints);
  const metrics = (std.metrics.length ? std.metrics : inferMetrics(ev.payload)).map((m) => ({ ...m, state: metricState(m, inc.severity) }));
  const rawError = pick(std.rawOutput, inferRaw(ev.payload));
  const entityId = pick(std.entity?.id, inferred.entityId, c.entityId !== '-' ? c.entityId : null);
  const fqdn = (inc.sourceHints ?? []).find((h) => FQDN_RE.test(h)) ?? null;
  const parent = upstream[0] ?? null;
  const partial = inc.sourceInstanceId !== '-' && !inc.sourceInstanceName; // nom d'instance introuvable dans le délai
  return {
    version: 1,
    capturedAt: new Date(now),
    partial,
    summary: std.summary,
    target: {
      moduleId: inc.sourceModule, moduleName: inc.sourceModule, instanceId: inc.sourceInstanceId, instanceName: inc.sourceInstanceName ?? null,
      entityType: pick(std.entity?.type, inferred.entityType),
      entityId, entityName: pick(std.entity?.name, inferred.entityName, entityId),
      ipAddress: pick(std.entity?.ip, inferred.ip), fqdn,
      deepLink: inc.sourceModule === 'core' ? null : { moduleId: inc.sourceModule, instanceId: inc.sourceInstanceId === '-' ? null : inc.sourceInstanceId, entityType: pick(std.entity?.type, inferred.entityType), entityId },
    },
    snapshot: {
      metrics, rawError,
      topologyContext: {
        parent: parent ? { name: bound(parent.name ?? parent.key, 160), ips: (parent.ips ?? []).slice(0, 4).map((i) => bound(i, 64)), status: parent.status ?? null, moduleId: parent.sources?.[0]?.moduleId ?? null, instanceId: parent.sources?.[0]?.instanceId ?? null } : (inferred.parentName ? { name: inferred.parentName, ips: [], status: null, moduleId: inc.sourceModule, instanceId: inc.sourceInstanceId } : null),
        upstreamCount: upstream.length,
        impacted: [], // calculé à la lecture (incidents enfants corrélés, cf. engine.detail)
      },
    },
    suggestedActions: std.suggestedActions,
    aiTriage: null,
  };
}

/** Résumé léger pour les listes / le Widget : jamais rawError ni aiTriage. */
export function contextLineOf(inc) {
  const d = inc.diagnostics;
  if (!d) return null;
  const m = (d.snapshot?.metrics ?? []).find((x) => x.state === 'danger') ?? (d.snapshot?.metrics ?? []).find((x) => x.state === 'warn') ?? d.snapshot?.metrics?.[0] ?? null;
  return {
    instanceName: d.target?.instanceName ?? null, entityName: d.target?.entityName ?? null, entityType: d.target?.entityType ?? null, ip: d.target?.ipAddress ?? null,
    keyMetric: m ? { label: m.label, value: m.value, unit: m.unit, threshold: m.threshold, state: m.state } : null,
  };
}

/** Prompt de triage : uniquement des données déjà expurgées, bornées. */
export function triagePrompt(inc) {
  const d = inc.diagnostics; const t = d.target;
  const metrics = d.snapshot.metrics.map((m) => `${m.label}=${m.value}${m.unit} (seuil: ${m.threshold ?? 'n/a'})`).join('; ') || 'n/a';
  return [
    'Analyse en LECTURE SEULE cet incident d\'infrastructure. Réponds UNIQUEMENT par un objet JSON : {"probableCause": "1-2 phrases", "suggestedChecks": ["2 à 3 vérifications concrètes ou outils MCP en lecture seule"]}.',
    `Type d'événement: ${inc.eventType}; gravité: ${inc.severity}; module: ${t.moduleId}; instance: ${t.instanceName ?? t.instanceId}.`,
    `Entité: ${t.entityType ?? '?'} ${t.entityName ?? '-'} (${t.ipAddress ?? 'IP inconnue'}).`,
    `Métriques: ${metrics}.`,
    `Erreur brute: ${(d.snapshot.rawError ?? 'n/a').slice(0, 1200)}`,
    d.snapshot.topologyContext.parent ? `Équipement parent: ${d.snapshot.topologyContext.parent.name}.` : '',
  ].filter(Boolean).join('\n');
}

/** Extrait { probableCause, suggestedChecks } d'un rapport (JSON attendu, repli texte). */
export function parseTriage(report) {
  const text = String(report ?? '');
  let obj = null;
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { obj = JSON.parse(m[0]); } catch { obj = null; } }
  const cause = bound(obj?.probableCause ?? text.split(/\n\s*\n/)[0], 500);
  const checks = (Array.isArray(obj?.suggestedChecks) ? obj.suggestedChecks : []).map((x) => bound(x, 200)).filter(Boolean).slice(0, 3);
  return cause ? { probableCause: redact(cause, 500), suggestedChecks: checks } : null;
}

/**
 * Pré-diagnostic IA. `serial` = file de mutation du moteur (écritures courtes uniquement : l'appel IA, long, est hors file).
 * Co-Pilote absent ⇒ `available()` faux et aucun triage ; toute erreur ⇒ `aiTriage.status = 'failed'`, jamais d'exception.
 */
export function createTriage(ctx, { store, serial, topo, now = () => Date.now(), log = () => {}, isEnabled = () => true }) {
  let chain = Promise.resolve(); // un seul triage à la fois
  const copilotAvailable = () => { try { return isEnabled() && !!ctx.mcp?.listTools?.({ readOnly: true }).some((t) => t.name === TRIAGE_TOOL); } catch { return false; } };

  const patch = (id, aiTriage) => serial(async () => {
    const inc = await store.getIncident(id);
    if (!inc?.diagnostics) return;
    inc.diagnostics.aiTriage = aiTriage; await store.saveIncident(inc);
  });

  async function run(id) {
    const inc = await store.getIncident(id);
    if (!isEnabled() || !inc?.active || !inc.diagnostics || inc.status === 'suppressed' || inc.correlated || inc.diagnostics.aiTriage?.status === 'pending') return;
    const instanceId = await withTimeout(topo.findInstance('ologicos-copilot'), PROBE_TIMEOUT_MS, null);
    if (!instanceId) return;
    await patch(id, { status: 'pending', at: new Date(now()) });
    try {
      const r = await ctx.mcp.callTool(TRIAGE_TOOL, { instanceId, question: triagePrompt(inc), language: 'fr' }, { actor: 'triage', readOnly: true, signal: AbortSignal.timeout(TRIAGE_TIMEOUT_MS) });
      const parsed = r?.found && !r.isError ? parseTriage(r.value?.report ?? r.value) : null;
      await patch(id, parsed ? { status: 'done', at: new Date(now()), ...parsed } : { status: 'failed', at: new Date(now()) });
    } catch (e) { log(e, 'incident-center triage'); await patch(id, { status: 'failed', at: new Date(now()) }).catch(() => {}); }
  }

  return {
    available: copilotAvailable,
    /** Déclenche (sans attendre) le triage d'un incident ; renvoie la promesse pour les tests. */
    request(id, { force = false } = {}) {
      if (!force && !copilotAvailable()) return Promise.resolve();
      const p = chain.then(() => run(id)).catch((e) => log(e, 'incident-center triage'));
      chain = p;
      return p;
    },
  };
}
