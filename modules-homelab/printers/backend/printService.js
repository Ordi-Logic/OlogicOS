// Moteur d'impression PDF : IPP Print-Job (RFC 8011) avec repli JetDirect RAW (9100, opt-in `rawPdf`). Journal `jobs`, événements, codes génériques.
import { OP, TAG, str, int, encodeRequest, attrsOf, isSuccess } from './ipp/codec.js';
import { ippRequest, operationAttrs } from './collectors/ippPrinter.js';
export { refreshJob } from './collectors/ippPrinter.js';
import { normalizeConfig, PrinterError, codeOf, MEDIA } from './common.js';
import { snapshotOf } from './collect.js';
import { recordJob, updateJob } from './state.js';

export const MAX_PDF_BYTES = 8 * 1024 * 1024;
export const COLOR_MODES = ['auto', 'monochrome', 'color'];
const BLOCKING = ['jammed', 'noPaper'];
const cleanName = (s, d = 'document') => (String(s ?? d).replace(/[^\w .,()\-éèêàùçÉÈÀÙÇ]/g, '_').slice(0, 100) || d);

/** Valide les options d'impression (normalisation + défauts d'instance). Lève PrinterError('invalid_input'). */
export function normalizeJob(opts, cfg) {
  const pdf = opts.pdfBuffer;
  if (!Buffer.isBuffer(pdf) || pdf.length < 8 || pdf.length > MAX_PDF_BYTES || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new PrinterError('invalid_input');
  const copies = opts.copies === undefined ? 1 : Number(opts.copies);
  const colorMode = opts.colorMode ?? 'auto';
  const mediaSize = opts.mediaSize ?? cfg.defaultMediaSize;
  if (!Number.isInteger(copies) || copies < 1 || copies > 10 || !COLOR_MODES.includes(colorMode) || !MEDIA.includes(mediaSize)) throw new PrinterError('invalid_input');
  return { pdf, copies, colorMode, mediaSize, duplex: opts.duplex === undefined ? cfg.defaultDuplex : opts.duplex === true, jobName: cleanName(opts.jobName) };
}

function printAttrs(j, tier) {
  const job = [['copies', int(j.copies)]];
  if (tier === 'full') {
    job.push(['sides', str(TAG.KEYWORD, j.duplex ? 'two-sided-long-edge' : 'one-sided')], ['media', str(TAG.KEYWORD, j.mediaSize)]);
    if (j.colorMode !== 'auto') job.push(['print-color-mode', str(TAG.KEYWORD, j.colorMode)]);
  }
  return job;
}

async function ippPrint(ctx, cfg, j) {
  let last = 'PROTOCOL';
  for (const tier of ['full', 'minimal']) { // une imprimante qui refuse les attributs optionnels est réessayée avec le strict minimum
    const body = encodeRequest({
      operationId: OP.PRINT_JOB, requestId: 2,
      groups: [{ tag: TAG.OPERATION, attrs: [...operationAttrs(cfg), ['requesting-user-name', str(TAG.NAME, 'OlogicOS')], ['job-name', str(TAG.NAME, j.jobName)], ['document-format', str(TAG.MIME, 'application/pdf')]] },
        { tag: TAG.JOB, attrs: printAttrs(j, tier) }],
      data: j.pdf,
    });
    const resp = await ippRequest(ctx, cfg, body, { timeoutMs: 60_000, maxBytes: 262_144 });
    if (isSuccess(resp.status)) {
      const ja = attrsOf(resp, TAG.JOB);
      return { transport: 'ipp', ippJobId: Number.isInteger(ja['job-id']) ? ja['job-id'] : null, status: 'submitted' };
    }
    last = resp.status === 0x040a || resp.status === 0x040f ? 'UNSUPPORTED_FORMAT' : resp.status === 0x0409 || resp.status === 0x0507 ? 'BUSY' : 'REJECTED';
    if (last === 'UNSUPPORTED_FORMAT') break;
    if (resp.status !== 0x040b && resp.status !== 0x0400) break; // seul « attributs non supportés » justifie le second essai
  }
  throw new PrinterError(last);
}

/** JetDirect RAW : enveloppe PJL minimale (copies, recto-verso, papier) puis PDF. Réservé aux imprimantes déclarées `rawPdf`. */
async function rawPrint(ctx, cfg, j) {
  const ip = await ctx.connectors.net.resolve(cfg.host);
  const uel = '\x1b%-12345X';
  const pjl = `${uel}@PJL\r\n@PJL SET COPIES=${j.copies}\r\n@PJL SET DUPLEX=${j.duplex ? 'ON' : 'OFF'}\r\n@PJL SET PAPER=${j.mediaSize.startsWith('na_letter') ? 'LETTER' : 'A4'}\r\n@PJL ENTER LANGUAGE=PDF\r\n`;
  const data = Buffer.concat([Buffer.from(pjl, 'latin1'), j.pdf, Buffer.from(`\r\n${uel}`, 'latin1')]);
  try { await ctx.connectors.net.tcpSend(ip, 9100, data, { timeoutMs: 60_000 }); } catch (e) { throw new PrinterError(codeOf(e)); }
  return { transport: 'raw', ippJobId: null, status: 'submitted' };
}

/**
 * Service réutilisable. `printDocument({ instanceId, pdfBuffer, jobName, copies, duplex, mediaSize, colorMode, actor, source })`
 * → { ok, status, jobId, ippJobId, transport } | { ok:false, code, warning?, errors? } ; ne lève que pour une entrée invalide / instance inconnue.
 */
export function createPrintService(ctx) {
  async function fail(instance, base, code, extra = {}) {
    await recordJob(ctx, instance.id, { ...base, status: 'failed', code });
    ctx.events.emit('printers.print_job_failed', { name: instance.name, host: instance.config?.host, job: base.name, code }, { instanceId: instance.id, severity: 'warning', persist: true });
    return { ok: false, code, ...extra };
  }

  async function printDocument(opts) {
    const instance = await ctx.getInstance(opts.instanceId); // 404 si l'instance n'appartient pas au module
    const cfg = normalizeConfig(instance.config);
    const j = normalizeJob(opts, cfg);
    const base = { name: j.jobName, source: String(opts.source ?? 'api').slice(0, 24), actor: opts.actor ? String(opts.actor).slice(0, 64) : null, copies: j.copies, duplex: j.duplex, media: j.mediaSize, colorMode: j.colorMode, bytes: j.pdf.length, transport: null };
    if (instance.enabled === false || !cfg.printEnabled) return fail(instance, base, 'PRINT_DISABLED');
    // Contrôle préalable : en ligne et ni bourrage ni bac vide.
    const snap = await snapshotOf(instance, ctx, { maxAgeMs: 30_000 });
    if (!snap || snap.status === 'down') return fail(instance, base, 'OFFLINE');
    const blocking = (snap.errors ?? []).filter((e) => BLOCKING.includes(e));
    if (blocking.length) return fail(instance, base, 'PRINTER_BLOCKED', { warning: true, errors: blocking });
    let sent; let ippErr = null;
    try { sent = await ippPrint(ctx, cfg, j); } catch (e) { ippErr = e instanceof PrinterError ? e : new PrinterError('FAILED'); }
    if (!sent && cfg.rawPdf && ['UNREACHABLE', 'UNSUPPORTED_FORMAT', 'PROTOCOL', 'TIMEOUT'].includes(ippErr?.code)) {
      try { sent = await rawPrint(ctx, cfg, j); } catch (e) { ippErr = e instanceof PrinterError ? e : new PrinterError('FAILED'); }
    }
    if (!sent) return fail(instance, base, ippErr?.code ?? 'FAILED');
    const jobId = await recordJob(ctx, instance.id, { ...base, transport: sent.transport, status: sent.status, ippJobId: sent.ippJobId });
    ctx.events.emit('printers.job_submitted', { name: instance.name, host: cfg.host, job: j.jobName, transport: sent.transport }, { instanceId: instance.id, severity: 'info', persist: true });
    return { ok: true, status: sent.status, jobId: jobId ? String(jobId) : null, ippJobId: sent.ippJobId, transport: sent.transport };
  }
  return { printDocument, updateJob };
}
