// Collecteur IPP/IPPS (RFC 8011) : Get-Printer-Attributes. Le transport passe par ctx.connectors.rest (HTTP POST application/ipp).
import { OP, TAG, str, int, encodeRequest, decodeResponse, attrsOf, isSuccess } from '../ipp/codec.js';
import { ippUrl, ippPrinterUri, PrinterError } from '../common.js';
import { reasonsToErrors, supplyColor } from '../decode.js';

const REQUESTED = ['printer-make-and-model', 'printer-uuid', 'printer-state', 'printer-state-reasons', 'printer-state-message', 'marker-names', 'marker-colors',
  'marker-levels', 'marker-types', 'marker-low-levels', 'printer-impressions-completed', 'printer-info', 'printer-location', 'document-format-supported',
  'sides-supported', 'media-supported', 'color-supported', 'printer-is-accepting-jobs', 'printer-device-id'];
const STATE = { 3: 'idle', 4: 'printing', 5: 'stopped' };
const JOB_STATE = { 3: 'submitted', 4: 'submitted', 5: 'submitted', 6: 'submitted', 7: 'failed', 8: 'failed', 9: 'completed' }; // 7 canceled · 8 aborted · 9 completed

/** Requête IPP générique → réponse décodée. Lève PrinterError (codes génériques). */
export async function ippRequest(ctx, cfg, body, { timeoutMs = 10_000, maxBytes = 1_048_576 } = {}) {
  let res;
  try {
    res = await ctx.connectors.rest.request({
      method: 'POST', url: ippUrl(cfg), headers: { 'content-type': 'application/ipp', accept: 'application/ipp' }, body,
      responseType: 'buffer', insecure: cfg.ignoreSslErrors, timeoutMs, maxBytes,
    });
  } catch (e) { throw new PrinterError(e?.code === 'TLS' ? 'TLS' : e?.code === 'TIMEOUT' ? 'TIMEOUT' : 'UNREACHABLE'); }
  if (res.status === 401 || res.status === 403) throw new PrinterError('AUTH');
  if (res.status === 426) throw new PrinterError('TLS_REQUIRED');
  if (res.status < 200 || res.status >= 300) throw new PrinterError('PROTOCOL');
  try { return decodeResponse(res.body); } catch { throw new PrinterError('PROTOCOL'); }
}

export const operationAttrs = (cfg) => [
  ['attributes-charset', str(TAG.CHARSET, 'utf-8')], ['attributes-natural-language', str(TAG.LANGUAGE, 'en')], ['printer-uri', str(TAG.URI, ippPrinterUri(cfg))],
];

/** Version pure : attributs IPP → instantané normalisé. */
export function buildIppSnapshot(a) {
  const arr = (v) => (v === undefined || v === null ? [] : [].concat(v));
  const names = arr(a['marker-names']); const colors = arr(a['marker-colors']); const levels = arr(a['marker-levels']); const types = arr(a['marker-types']);
  const lows = arr(a['marker-low-levels']);
  const supplies = names.map((name, i) => {
    const level = Number(levels[i]); const type = String(types[i] ?? '').toLowerCase();
    const kind = /toner/.test(type) ? 'toner' : /ink/.test(type) ? 'ink' : /waste/.test(type) ? 'waste' : /drum|opc|imaging/.test(type) ? 'drum' : /fuser/.test(type) ? 'fuser' : /toner|ink/.test(String(name).toLowerCase()) ? 'toner' : 'other';
    const known = Number.isFinite(level) && level >= 0 && level <= 100;
    return { index: String(i + 1), kind, color: supplyColor(String(colors[i] ?? '').startsWith('#') ? '' : colors[i], name), description: String(name).slice(0, 120), pct: known ? level : null, state: known ? 'known' : level === -3 ? 'ok' : 'unknown', level: Number.isFinite(level) ? level : null, max: 100, lowAt: Number.isFinite(Number(lows[i])) ? Number(lows[i]) : null };
  });
  const reasons = arr(a['printer-state-reasons']).filter((r) => r !== 'none');
  const uuid = String(a['printer-uuid'] ?? '').replace(/^urn:uuid:/, '');
  return {
    protocol: 'ipp', model: String(a['printer-make-and-model'] ?? a['printer-info'] ?? '').slice(0, 120), serial: null, uuid: uuid || null,
    printerState: STATE[Number(a['printer-state'])] ?? 'unknown', errors: reasonsToErrors(reasons), reasons: reasons.slice(0, 20).map((r) => String(r).slice(0, 60)),
    lcd: a['printer-state-message'] ? [String(a['printer-state-message']).slice(0, 80)] : [], supplies, trays: [],
    pageCount: Number.isFinite(Number(a['printer-impressions-completed'])) ? Number(a['printer-impressions-completed']) : null,
    capabilities: {
      pdf: arr(a['document-format-supported']).includes('application/pdf'), formats: arr(a['document-format-supported']).slice(0, 20),
      duplex: arr(a['sides-supported']).some((s) => String(s).startsWith('two-sided')), color: a['color-supported'] === true, accepting: a['printer-is-accepting-jobs'] !== false,
    },
  };
}

export async function collectIpp(ctx, cfg) {
  const body = encodeRequest({ operationId: OP.GET_PRINTER_ATTRIBUTES, groups: [{ tag: TAG.OPERATION, attrs: [...operationAttrs(cfg), ['requested-attributes', REQUESTED.map((k) => str(TAG.KEYWORD, k))]] }] });
  const resp = await ippRequest(ctx, cfg, body);
  if (!isSuccess(resp.status)) throw new PrinterError('PROTOCOL');
  return buildIppSnapshot(attrsOf(resp, TAG.PRINTER));
}

/** Interroge l'état d'un travail IPP. → { status: 'submitted'|'completed'|'failed', pages } */
export async function refreshJob(ctx, cfg, ippJobId) {
  if (!Number.isInteger(ippJobId)) return null;
  const body = encodeRequest({ operationId: OP.GET_JOB_ATTRIBUTES, requestId: 3, groups: [{ tag: TAG.OPERATION, attrs: [...operationAttrs(cfg), ['job-id', int(ippJobId)], ['requested-attributes', ['job-state', 'job-media-sheets-completed', 'job-impressions-completed'].map((k) => str(TAG.KEYWORD, k))]] }] });
  const resp = await ippRequest(ctx, cfg, body, { timeoutMs: 8000, maxBytes: 65_536 });
  if (!isSuccess(resp.status)) return null;
  const a = attrsOf(resp, TAG.JOB);
  const pages = Number.isInteger(a['job-media-sheets-completed']) ? a['job-media-sheets-completed'] : Number.isInteger(a['job-impressions-completed']) ? a['job-impressions-completed'] : null;
  return { status: JOB_STATE[a['job-state']] ?? 'submitted', pages };
}

