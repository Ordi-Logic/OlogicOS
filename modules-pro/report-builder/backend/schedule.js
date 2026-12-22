// Calcul du dernier créneau planifié échu (heure locale du serveur). Pure : testable sans horloge.
/** → { slot: 'YYYY-MM-DDTHH', at: Date } ou null si la planification est inactive. */
export function lastSlot(schedule, now = new Date()) {
  if (!schedule?.enabled) return null;
  const hour = schedule.hour ?? 6;
  const at = new Date(now);
  at.setMinutes(0, 0, 0); at.setHours(hour);
  const ok = (d) => (schedule.frequency === 'daily' ? true : schedule.frequency === 'weekly' ? d.getDay() === (schedule.dayOfWeek ?? 1) : d.getDate() === Math.min(schedule.dayOfMonth ?? 1, 28));
  for (let k = 0; k < 40; k++) {
    const d = new Date(at); d.setDate(at.getDate() - k);
    if (d <= now && ok(d)) return { slot: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(hour).padStart(2, '0')}`, at: d };
  }
  return null;
}
/** Prochain créneau (pour le widget « à venir »). */
export function nextSlot(schedule, now = new Date()) {
  if (!schedule?.enabled) return null;
  const hour = schedule.hour ?? 6;
  for (let k = 0; k < 40; k++) {
    const d = new Date(now); d.setDate(now.getDate() + k); d.setHours(hour, 0, 0, 0);
    if (d <= now) continue;
    const ok = schedule.frequency === 'daily' ? true : schedule.frequency === 'weekly' ? d.getDay() === (schedule.dayOfWeek ?? 1) : d.getDate() === Math.min(schedule.dayOfMonth ?? 1, 28);
    if (ok) return d;
  }
  return null;
}
