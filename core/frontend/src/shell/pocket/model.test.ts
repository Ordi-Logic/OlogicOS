import { describe, expect, it } from 'vitest';
import { bySeverity, groupOf, localized, normalizeIncident, pocketActions, worstStatus } from './model';
import type { ModuleInfo } from '../../types';

describe('textes localisés d\'incident', () => {
  it('title {fr,en} et contextLine objet deviennent des chaînes', () => {
    const inc = normalizeIncident({ id: 'x', title: { fr: 'Alerte FR', en: 'Alert EN' }, severity: 'warning', status: 'open',
      contextLine: { instanceName: 'NAS', entityName: 'pool1', ip: '10.0.0.2', keyMetric: { label: 'Usage', value: 91, unit: '%' } } }, 'en');
    expect(inc.title).toBe('Alert EN');
    expect(inc.contextLine).toBe('NAS · pool1 · 10.0.0.2 · Usage 91 %');
    expect(normalizeIncident({ id: 'y', title: { fr: 'FR', en: 'EN' }, severity: 'info', status: 'open', contextLine: null }, 'fr')).toMatchObject({ title: 'FR', contextLine: undefined });
    expect(typeof localized({ de: 'x' }, 'fr')).toBe('string');
  });
});

describe('pocket model', () => {
  it('regroupe les catégories', () => {
    expect(groupOf('virtualization')).toBe('infrastructure');
    expect(groupOf('network')).toBe('network');
    expect(groupOf('database')).toBe('database');
    expect(groupOf('media')).toBe('home');
    expect(groupOf('backup')).toBe('ops');
    expect(groupOf('inconnu')).toBe('other');
    expect(groupOf(undefined)).toBe('other');
  });
  it('pire état des instances actives', () => {
    expect(worstStatus([])).toBe('unknown');
    expect(worstStatus([{ status: 'ok', enabled: true }, { status: 'degraded', enabled: true }])).toBe('degraded');
    expect(worstStatus([{ status: 'down', enabled: false }, { status: 'ok', enabled: true }])).toBe('ok');
  });
  it('trie par gravité', () => {
    const l = [{ severity: 'warning' }, { severity: 'critical' }, { severity: 'info' }].map((s, i) => ({ id: String(i), title: '', status: 'open', ...s })) as never[];
    expect([...l].sort(bySeverity).map((i: { severity: string }) => i.severity)).toEqual(['critical', 'warning', 'info']);
  });
  it('liste les actions déclarées par manifeste', () => {
    const mods = [{ id: 'm', status: 'loaded', manifest: { ui: { pocket: { quickActions: [{ id: 'a', tool: 't', label: 'l' }] } } } }, { id: 'x', status: 'error', manifest: null }] as unknown as ModuleInfo[];
    expect(pocketActions(mods).map((a) => a.key)).toEqual(['m:a']);
  });
});
