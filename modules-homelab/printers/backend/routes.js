// Routes montées sous /api/modules/printers. Lecture : tout rôle autorisé sur le module ; impression : admin|operator (+ ctx.getInstance → 404).
import { collect, snapshotOf } from './collect.js';
import { createPrintService, MAX_PDF_BYTES, COLOR_MODES } from './printService.js';
import { buildTestPage } from './testpage.js';
import { normalizeConfig, MEDIA, PrinterError } from './common.js';
import { loadHistory, listJobs, loadLatest } from './state.js';

const params = { type: 'object', required: ['instanceId'], properties: { instanceId: { type: 'string', maxLength: 64 } } };
const HTTP = { invalid_input: 400, invalid_config: 400, PRINT_DISABLED: 409, PRINTER_BLOCKED: 409, OFFLINE: 409, UNSUPPORTED_FORMAT: 422, BUSY: 503, AUTH: 502, TIMEOUT: 504 };

/** Réponse d'impression → code HTTP (échec = 409 pour un avertissement d'état, 502 pour une panne de transport). */
const replyOf = (reply, r) => { if (r.ok) return r; reply.code(HTTP[r.code] ?? 502); return r; };

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const printer = createPrintService(ctx);
  const userOf = (req) => (req.currentUser && String(req.currentUser.username ?? req.currentUser._id ?? req.currentUser.id)) || null;
  const wrap = async (fn) => {
    try { return await fn(); } catch (e) {
      if (e instanceof PrinterError) throw Object.assign(new Error(e.code), { statusCode: HTTP[e.code] ?? 400 });
      throw e;
    }
  };

  router.get('/:instanceId/status', { schema: { params, querystring: { type: 'object', properties: { refresh: { type: 'boolean' } } } } }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    const snapshot = req.query.refresh ? (await collect(inst, ctx, { force: true })).snapshot : (await loadLatest(ctx, inst.id)) ?? (inst.enabled ? await snapshotOf(inst, ctx) : null);
    return { instanceId: inst.id, snapshot };
  });

  router.get('/:instanceId/history', { schema: { params, querystring: { type: 'object', properties: { days: { type: 'integer', enum: [30, 90, 365], default: 30 } } } } }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    return { instanceId: inst.id, days: req.query.days, samples: await loadHistory(ctx, inst.id, req.query.days) };
  });

  router.get('/:instanceId/jobs', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } } } } }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    return { instanceId: inst.id, jobs: await listJobs(ctx, inst.id, req.query.limit) };
  });

  // Impression d'un PDF fourni en base64 (JSON) — taille bornée, signature %PDF- vérifiée par le service.
  router.post('/:instanceId/print', {
    ...act, bodyLimit: Math.ceil(MAX_PDF_BYTES * 1.4) + 4096,
    schema: { params, body: { type: 'object', required: ['pdfBase64'], additionalProperties: false, properties: {
      pdfBase64: { type: 'string', maxLength: Math.ceil(MAX_PDF_BYTES * 1.4) }, jobName: { type: 'string', maxLength: 100 },
      copies: { type: 'integer', minimum: 1, maximum: 10 }, duplex: { type: 'boolean' }, mediaSize: { enum: MEDIA }, colorMode: { enum: COLOR_MODES },
    } } },
  }, async (req, reply) => wrap(async () => {
    const inst = await getInstance(req.params.instanceId);
    const { pdfBase64, ...o } = req.body;
    return replyOf(reply, await printer.printDocument({ ...o, instanceId: inst.id, pdfBuffer: Buffer.from(pdfBase64, 'base64'), source: 'api', actor: userOf(req) }));
  }));

  router.post('/:instanceId/test-page', { ...act, schema: { params } }, async (req, reply) => wrap(async () => {
    const inst = await getInstance(req.params.instanceId);
    const cfg = normalizeConfig(inst.config);
    const snap = await loadLatest(ctx, inst.id);
    const pdfBuffer = buildTestPage({ name: inst.name, host: cfg.host, model: snap?.model, mediaSize: cfg.defaultMediaSize });
    return replyOf(reply, await printer.printDocument({ instanceId: inst.id, pdfBuffer, jobName: 'OlogicOS test page', copies: 1, source: 'test', actor: userOf(req) }));
  }));
}
