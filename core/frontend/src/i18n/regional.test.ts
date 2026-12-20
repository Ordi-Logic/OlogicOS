import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatRegional, installRegionalFormats, uninstallRegionalFormats } from './regional';
import { useAuth } from '../auth/session';

const D = new Date('2026-12-31T23:30:15Z');
const as = (p: object) => useAuth.setState({ user: { id: 'u', email: 'a@x.io', role: 'admin', locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [], ...p }, status: 'authed' });

describe('formats régionaux', () => {
  beforeEach(() => installRegionalFormats());
  afterEach(() => { uninstallRegionalFormats(); useAuth.setState({ user: null, status: 'anon' }); });

  it('formatRegional : fuseau + formats explicites', () => {
    expect(formatRegional(D, 'fr', { timeZone: 'America/Toronto', dateFormat: 'ymd', timeFormat: '24h' }, 'string', true)).toBe('2026-12-31 18:30:15');
    expect(formatRegional(D, 'fr', { timeZone: 'Asia/Tokyo', dateFormat: 'dmy', timeFormat: '12h' })).toBe('01/01/2027 8:30 AM');
    expect(formatRegional(D, 'fr', { timeZone: 'UTC', dateFormat: 'mdy', timeFormat: 'auto' }, 'date')).toBe('12/31/2026');
  });

  it('toLocaleString sans option applique les réglages de l’utilisateur', () => {
    as({ timezone: 'America/Toronto', dateFormat: 'ymd', timeFormat: '24h' });
    expect(D.toLocaleString('fr')).toBe('2026-12-31 18:30:15');
    expect(D.toLocaleDateString('en')).toBe('2026-12-31');
    expect(D.toLocaleTimeString('fr')).toBe('18:30:15');
  });

  it('avec options : fuseau par défaut, format d’heure imposé, appelant prioritaire', () => {
    as({ timezone: 'Asia/Tokyo', timeFormat: '12h' });
    expect(D.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })).toBe('8:30 AM');
    expect(D.toLocaleTimeString('fr', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hourCycle: 'h23' })).toBe('23:30');
  });

  it('sans préférence ou date invalide : comportement natif', () => {
    as({});
    expect(D.toLocaleString('en-US', { timeZone: 'UTC' })).toBe('12/31/2026, 11:30:15 PM');
    as({ timezone: 'UTC', dateFormat: 'ymd' });
    expect(new Date('x').toLocaleString('fr')).toBe('Invalid Date');
  });
});
