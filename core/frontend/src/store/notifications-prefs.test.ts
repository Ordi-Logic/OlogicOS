import { describe, expect, it } from 'vitest';
import { wantsNotification, DEFAULT_PREFS } from './notifications';
import type { SystemEvent } from '../types';

const ev = (severity: string) => ({ id: 'e', type: 'x.y', ts: '', severity, moduleId: null, instanceId: null, payload: {} }) as unknown as SystemEvent;

describe('préférences de notification', () => {
  it('défaut : warning et plus, jamais info', () => {
    expect(wantsNotification(ev('info'))).toBe(false);
    expect(wantsNotification(ev('warning'))).toBe(true);
    expect(wantsNotification(ev('critical'))).toBe(true);
  });
  it('seuil personnel et coupure complète', () => {
    expect(wantsNotification(ev('warning'), { ...DEFAULT_PREFS, minSeverity: 'error' })).toBe(false);
    expect(wantsNotification(ev('error'), { ...DEFAULT_PREFS, minSeverity: 'error' })).toBe(true);
    expect(wantsNotification(ev('critical'), { ...DEFAULT_PREFS, inApp: false })).toBe(false);
  });
});
