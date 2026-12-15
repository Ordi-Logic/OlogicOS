// Entrée IA simplifiée → modèle de rapport conforme à `validateTemplate` (source de vérité unique du schéma).
// Fonctions pures (sans I/O) : la vérification des connecteurs du hub est injectée par le handler MCP.
import { validateTemplate, RANGES } from './validate.js';

const fail = (code, where) => Object.assign(new Error(code), { code, statusCode: 400, where });
const PERIOD_DAYS = { '24h': 1, '7d': 7, '30d': 30 };
export const EXPORT_FORMATS = ['pdf', 'html', 'markdown'];

/** "07:00" | "7" → heure entière (minutes ignorées : la planification est à l'heure). */
function hourOf(time, warnings) {
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(time));
  if (!m || Number(m[1]) > 23) throw fail('invalid_time', 'schedule.time');
  if (m[2] && m[2] !== '00') warnings.push(`schedule.time: la planification s'exécute à l'heure pleine (${m[1]}:00), minutes ignorées`);
  return Number(m[1]);
}

/** @returns {{ value: object, periodDays: number, format: string, warnings: string[] }} */
export function toTemplate(input) {
  const warnings = [];
  const format = input.format ?? 'pdf';
  if (!EXPORT_FORMATS.includes(format)) throw fail('invalid_format', 'format');
  const timeRange = input.timeRange ?? '7d';
  if (!RANGES.includes(timeRange)) throw fail('invalid_input', 'timeRange');
  const periodDays = PERIOD_DAYS[timeRange];

  const sched = input.schedule ?? {};
  if (sched.cron !== undefined) throw fail('cron_unsupported', 'schedule.cron');
  const schedule = {
    enabled: sched.enabled === true, frequency: sched.frequency, dayOfWeek: sched.dayOfWeek, dayOfMonth: sched.dayOfMonth,
    hour: sched.time !== undefined ? hourOf(sched.time, warnings) : sched.hour, periodDays,
  };
  if (schedule.enabled && !sched.frequency) schedule.frequency = 'weekly';

  let delivery;
  if (input.delivery) {
    if (format === 'markdown') throw fail('format_not_deliverable', 'delivery');
    delivery = { format, storage: input.delivery.storage, email: input.delivery.email, notify: input.delivery.notify, print: input.delivery.print };
  }
  const sections = (input.sections ?? []).map((s, i) => ({ id: s.id ?? `s${i + 1}`, type: s.type, ...(s.title !== undefined ? { title: s.title } : {}), ...(s.config !== undefined ? { config: s.config } : {}) }));
  const value = validateTemplate({
    name: input.name, description: input.description ?? '', category: input.category, sections, schedule, delivery,
    branding: { title: input.name },
  });
  return { value, periodDays, format, warnings };
}

/** Les ids de livraison doivent exister et être activés dans le hub, dans la bonne catégorie (jamais de config lue). */
export function checkDeliveryIds(delivery, options) {
  if (!delivery) return;
  const has = (id, cats) => options.some((o) => o.id === id && cats.includes(o.category));
  for (const id of delivery.storage ?? []) if (!has(id, ['storage'])) throw fail('unknown_integration', `delivery.storage:${id}`);
  for (const id of delivery.notify ?? []) if (!has(id, ['notification'])) throw fail('unknown_integration', `delivery.notify:${id}`);
  if (delivery.email?.instanceId && !has(delivery.email.instanceId, ['email'])) throw fail('unknown_integration', 'delivery.email.instanceId');
}

/** Résumé lisible de la structure créée (pour la réponse à l'IA). */
export const summarize = (t) => ({
  name: t.name.fr, category: t.category, sections: t.sections.map((s) => `${s.type}${s.title ? `: ${s.title.fr}` : ''}`),
  schedule: t.schedule.enabled ? `${t.schedule.frequency} à ${String(t.schedule.hour).padStart(2, '0')}:00, période ${t.schedule.periodDays} j` : 'aucune',
  delivery: t.delivery ? { format: t.delivery.format, storage: t.delivery.storage.length, email: !!t.delivery.email, notify: t.delivery.notify.length, print: !!t.delivery.print } : null,
});
