// Livraison best-effort d'une archive via le hub d'intégrations du cœur (ctx.integrations) : stockage, courriel, notification.
// Un échec de livraison n'invalide JAMAIS le rapport : il est consigné dans archive.deliveries (codes génériques, sans secret).
import { exportArchive } from './exporter.js';
import * as store from './store.js';

const DELIVERY_TIMEOUT_MS = 90_000;
const PRINT_TIMEOUT_MS = 45_000; // inférieur au délai global : une imprimante muette ne masque pas les autres canaux
const slug = (s) => String(s ?? 'report').normalize('NFD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 50) || 'report';

async function toBuffer(body) {
  if (typeof body === 'string' || Buffer.isBuffer(body)) return Buffer.from(body);
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

const codeOf = (e) => String(e?.code ?? 'FAILED').slice(0, 40);

const tplNameOf = (archive, lang) => archive.templateSnapshot?.name?.[lang] ?? archive.templateSnapshot?.name?.en ?? 'Report';
const periodOf = (archive) => `${new Date(archive.periodStart).toISOString().slice(0, 10)} → ${new Date(archive.periodEnd).toISOString().slice(0, 10)}`;
const PRINT_SOURCE = { schedule: 'schedule', mcp: 'copilot' };

/**
 * Impression d'une archive (toujours en PDF) sur une imprimante du module `printers`, via l'outil MCP interne `printers_submit_document`
 * (aucun import inter-modules ; portée limitée au module `printers`). Ne lève jamais → { kind:'print', instanceId, ok, code? }.
 */
export async function printArchive(ctx, instance, archive, print, { lang = 'fr', source, actor, pdf } = {}) {
  const base = { kind: 'print', instanceId: print?.printerInstanceId ?? null };
  if (!print?.printerInstanceId) return { ...base, ok: false, code: 'invalid_input' };
  if (!ctx.mcp) return { ...base, ok: false, code: 'PRINTERS_UNAVAILABLE' };
  try {
    let buffer = pdf;
    if (!buffer) {
      const logo = archive.templateSnapshot?.branding?.logo === 'custom' ? await store.getLogo(ctx, String(instance.id ?? instance._id)) : null;
      buffer = await toBuffer(exportArchive(archive, 'pdf', { lang, logo }).body);
    }
    const r = await ctx.mcp.callTool('printers_submit_document', {
      instanceId: print.printerInstanceId, pdfBase64: buffer.toString('base64'),
      jobName: `${tplNameOf(archive, lang)} — ${periodOf(archive)}`.slice(0, 100),
      copies: print.copies ?? 1, duplex: print.duplex ?? true, colorMode: print.colorMode ?? 'auto',
      source: source ?? PRINT_SOURCE[archive.trigger] ?? 'report', ...(actor ? { actor: String(actor).slice(0, 64) } : {}),
    }, { actor: 'delivery', modules: ['printers'], readOnly: false });
    if (!r?.found) return { ...base, ok: false, code: 'PRINTERS_UNAVAILABLE' };
    if (r.isError) return { ...base, ok: false, code: 'PRINT_FAILED' };
    return r.value?.ok ? { ...base, ok: true, ref: r.value.ippJobId ?? r.value.jobId ?? undefined } : { ...base, ok: false, code: String(r.value?.code ?? 'PRINT_FAILED').slice(0, 40) };
  } catch (e) {
    ctx.logger.warn({ code: codeOf(e) }, 'Impression du rapport échouée');
    return { ...base, ok: false, code: 'RENDER_FAILED' };
  }
}

/** → [{ kind, instanceId, ok, code?, ref? }] */
export async function deliverArchive(ctx, instance, archive, delivery, { lang = 'fr', printTimeoutMs = PRINT_TIMEOUT_MS } = {}) {
  const out = [];
  const integ = ctx.integrations;
  if (!delivery) return out;
  const iid = String(instance.id ?? instance._id);
  const tplName = tplNameOf(archive, lang);
  const period = periodOf(archive);
  let file = null;
  if (integ && (delivery.storage?.length || delivery.email)) {
    try {
      const logo = archive.templateSnapshot?.branding?.logo === 'custom' ? await store.getLogo(ctx, iid) : null;
      const x = exportArchive(archive, delivery.format ?? 'pdf', { lang, logo });
      file = { buffer: await toBuffer(x.body), mime: x.mime.split(';')[0], name: x.name };
    } catch (e) {
      for (const id of delivery.storage ?? []) out.push({ kind: 'storage', instanceId: id, ok: false, code: 'RENDER_FAILED' });
      if (delivery.email) out.push({ kind: 'email', instanceId: delivery.email.instanceId || null, ok: false, code: 'RENDER_FAILED' });
      ctx.logger.warn({ code: codeOf(e) }, 'Rendu de livraison échoué');
    }
  }
  if (file) {
    const d = new Date(archive.generatedAt);
    const folder = `reports/${slug(archive.templateSnapshot?.name?.en ?? tplName)}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    for (const id of delivery.storage ?? []) {
      try {
        const r = await integ.storage.upload({ instanceId: id, path: folder, filename: file.name, bufferOrStream: file.buffer, contentType: file.mime, metadata: { archiveId: archive.id, templateId: archive.templateId } });
        out.push({ kind: 'storage', instanceId: id, ok: true, ref: r.path });
      } catch (e) { out.push({ kind: 'storage', instanceId: id, ok: false, code: codeOf(e) }); }
    }
    if (delivery.email) {
      const r = await integ.email.send({
        instanceId: delivery.email.instanceId || undefined, to: delivery.email.to?.length ? delivery.email.to : undefined,
        subject: `${tplName} — ${period}`,
        hud: { title: tplName, message: `${period} · ${archive.status}`, severity: archive.status === 'ok' ? 'info' : 'warning', lang },
        attachments: [{ filename: file.name, contentType: file.mime, content: file.buffer }],
      });
      out.push({ kind: 'email', instanceId: delivery.email.instanceId || null, ok: r.ok, ...(r.ok ? {} : { code: r.code }) });
    }
  }
  // Impression : canal indépendant (son échec n'affecte ni le stockage, ni le courriel, ni la notification) ; PDF réutilisé si déjà rendu.
  // Lancée en parallèle des notifications, avec son propre délai.
  let timer;
  const printing = delivery.print ? Promise.race([
    printArchive(ctx, instance, archive, delivery.print, { lang, pdf: file && file.mime === 'application/pdf' ? file.buffer : undefined }),
    new Promise((res) => { timer = setTimeout(() => res({ kind: 'print', instanceId: delivery.print.printerInstanceId ?? null, ok: false, code: 'TIMEOUT' }), printTimeoutMs); }),
  ]) : null;
  const printAt = out.length;
  for (const id of integ ? delivery.notify ?? [] : []) {
    const r = await integ.notify({
      instanceId: id, severity: archive.status === 'ok' ? 'info' : 'warning', title: `${tplName}`, message: lang === 'en' ? 'Report generated.' : 'Rapport généré.',
      fields: [{ name: lang === 'en' ? 'Period' : 'Période', value: period, inline: true }, { name: lang === 'en' ? 'Status' : 'Statut', value: archive.status, inline: true }],
    });
    out.push({ kind: 'notify', instanceId: id, ok: r.ok, ...(r.ok ? {} : { code: r.code }) });
  }
  if (printing) { out.splice(printAt, 0, await printing); clearTimeout(timer); }
  return out;
}

/** Livre puis consigne le résultat ; ne lève jamais. Retourne la liste des livraisons. */
export async function deliverAndRecord(ctx, instance, archive, delivery, opts) {
  if (!delivery) return [];
  const iid = String(instance.id ?? instance._id);
  let deliveries;
  try {
    deliveries = await Promise.race([
      deliverArchive(ctx, instance, archive, delivery, opts),
      new Promise((_, rej) => { const t = setTimeout(() => rej(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })), DELIVERY_TIMEOUT_MS); t.unref?.(); }),
    ]);
  } catch (e) { deliveries = [{ kind: 'all', instanceId: null, ok: false, code: codeOf(e) }]; }
  if (!deliveries.length) return deliveries;
  await store.recordDeliveries(ctx, iid, archive.id, deliveries).catch(() => {});
  const failed = deliveries.filter((d) => !d.ok).length;
  ctx.events.emit(failed ? 'report-builder.delivery_failed' : 'report-builder.delivered',
    { archiveId: archive.id, templateId: archive.templateId, total: deliveries.length, failed }, { instanceId: iid, severity: failed ? 'warning' : 'info', persist: true });
  return deliveries;
}
