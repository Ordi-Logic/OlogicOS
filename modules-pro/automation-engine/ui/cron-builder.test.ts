import { describe, expect, it } from 'vitest';
import { buildCron, parseCronState } from './CronBuilder';

describe('CronBuilder — expression ↔ réglages', () => {
  const cases: [string, string][] = [
    ['* * * * *', 'minutes'], ['*/15 * * * *', 'minutes'], ['30 * * * *', 'hourly'], ['0 3 * * *', 'daily'],
    ['30 8 * * 1,2,3,4,5', 'weekly'], ['0 22 * * 0', 'weekly'], ['0 6 1 * *', 'monthly'],
  ];
  it.each(cases)('« %s » est reconnue comme %s et reconstruite à l\'identique', (expr, mode) => {
    const s = parseCronState(expr);
    expect(s.mode).toBe(mode);
    expect(buildCron(s)).toBe(expr);
  });
  it('plage de jours 1-5 : reconnue, normalisée en liste', () => {
    const s = parseCronState('0 9 * * 1-5');
    expect(s.mode).toBe('weekly'); expect(s.days).toEqual([1, 2, 3, 4, 5]); expect(buildCron(s)).toBe('0 9 * * 1,2,3,4,5');
  });
  it('7 = dimanche', () => { expect(parseCronState('0 9 * * 7').days).toEqual([0]); });
  it('expression avancée : mode personnalisé, conservée telle quelle (aucune perte)', () => {
    for (const e of ['0 3 1,15 * *', '*/7 * * * *', '0 0 * 6 *', '5 4 * * 1#2']) expect(parseCronState(e).mode).toBe('custom');
    expect(buildCron(parseCronState('0 3 1,15 * *'))).toBe('');
  });
  it('heures et minutes sans zéro initial', () => { expect(buildCron({ ...parseCronState('0 3 * * *'), time: '07:05' })).toBe('5 7 * * *'); });
});
