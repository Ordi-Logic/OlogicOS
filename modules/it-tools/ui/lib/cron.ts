import { Cron } from 'croner';
import cronstrue from 'cronstrue/i18n';
import { ToolError } from './cidr';

export function describeCron(expression: string, lang: string, timezone: string, from = new Date()) {
  const expr = expression.trim();
  if (!expr) throw new ToolError('emptyInput');
  let next: Date[];
  try {
    next = new Cron(expr, { paused: true, timezone }).nextRuns(5, from);
  } catch (e) {
    throw new ToolError('invalidCron', e instanceof Error ? e.message : '');
  }
  let description: string | null = null;
  try { description = cronstrue.toString(expr, { locale: lang.startsWith('en') ? 'en' : 'fr', use24HourTimeFormat: true }); } catch { /* syntaxe connue de croner seul */ }
  return { description, next };
}
