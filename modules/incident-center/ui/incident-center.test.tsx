import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import Widget from './Widget';
import Workspace from './Workspace';

const apiFetch = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  useModules: () => ({ data: [{ id: 'proxmox-ve', status: 'loaded' }] }),
  useInstances: () => ({ data: [], isLoading: false }),
  useIntegrationOptions: () => ({ data: [] }),
}));

const incident = (over: Record<string, unknown> = {}) => ({
  id: 'inc1', fingerprint: 'ping-monitor:i1:status:srv1', title: { fr: 'Alerte ping-monitor.down — srv1', en: 'Alert ping-monitor.down — srv1' }, eventType: 'ping-monitor.down',
  severity: 'critical', status: 'open', sourceModule: 'ping-monitor', sourceInstanceId: 'i1', sourceInstanceName: 'Sonde', sourceEntityId: 'srv1', occurrenceCount: 4,
  firstSeenAt: '2026-01-01T10:00:00Z', lastSeenAt: '2026-01-01T10:05:00Z', acknowledgedAt: null, acknowledgedBy: null, resolvedAt: null, parentIncidentId: null,
  correlated: false, childCount: 1, escalating: true, timeline: [{ type: 'created', at: '2026-01-01T10:00:00Z', by: 'system' }, { type: 'note', at: '2026-01-01T10:02:00Z', by: 'op', note: 'je regarde' }], children: [], ...over,
});
const summary = { critical: 2, warning: 1, info: 0, suppressed: 3, unacknowledged: 2, correlated: 1, activeMaintenances: 1, mttrMs: 5_400_000, top: [{ id: 'inc1', title: incident().title, severity: 'critical', occurrenceCount: 4, correlated: false, escalating: true, sourceModule: 'ping-monitor', firstSeenAt: '2026-01-01T10:00:00Z' }] };

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:incident-center', fr, true, true);
  i18n.addResourceBundle('en', 'mod:incident-center', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/summary')) return summary;
    if (url.includes('/incidents/inc1')) return incident();
    if (url.includes('/incidents')) return [incident(), incident({ id: 'inc2', title: { fr: 'Alerte x.disk-high', en: 'Alert x.disk-high' }, severity: 'warning', correlated: true, childCount: 0, sourceModule: 'x' })];
    if (url.includes('/stats')) return { days: 7, total: 3, resolved: 2, active: 1, bySeverity: { critical: 1, warning: 2, info: 0 }, mttrMs: 600_000, topSources: [{ sourceModule: 'x', count: 2 }], noisy: [] };
    return [];
  });
});

describe('Widget', () => {
  it('affiche les compteurs, l\'incident le plus urgent avec ×N et acquitte en 1 clic', async () => {
    render(<Widget mode="single" instanceId="i1" />);
    await waitFor(() => expect(screen.getByTestId('count-critical')).toHaveTextContent('2'));
    expect(screen.getByTestId('count-warning')).toHaveTextContent('1');
    expect(screen.getByTestId('count-suppressed')).toHaveTextContent('3');
    expect(screen.getByText('×4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Acquitter' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/incident-center/incidents/inc1/ack', expect.objectContaining({ method: 'POST' })));
  });
});

describe('Workspace', () => {
  it('en-tête MTTR, liste filtrable et panneau de détail avec chronologie et actions', async () => {
    render(<Workspace />);
    await waitFor(() => expect(screen.getByTestId('mttr')).toHaveTextContent('90 min'));
    expect(screen.getByTestId('open-count')).toHaveTextContent('2');
    const rows = await screen.findAllByTestId('incident-row');
    expect(rows).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Sévérité'), { target: { value: 'warning' } });
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('severity=warning')));
    fireEvent.click((await screen.findAllByTestId('incident-row'))[0]!);
    expect(await screen.findByTestId('incident-detail')).toBeInTheDocument();
    expect(await screen.findAllByTestId('timeline-entry')).toHaveLength(2);
    for (const name of ['Sourdine 1 h', 'Sourdine 4 h', 'Sourdine 24 h', 'Marquer résolu']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sourdine 4 h' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/incident-center/incidents/inc1/snooze', expect.objectContaining({ json: { minutes: 240 } })));
  });

  it('bascule FR → EN sans texte en dur', async () => {
    await getI18n().changeLanguage('en');
    render(<Workspace />);
    expect(await screen.findByRole('tab', { name: 'Maintenance windows' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ Start an immediate maintenance' })).toBeInTheDocument();
    await getI18n().changeLanguage('fr');
  });

  it('onglet politiques : éditeur de paliers', async () => {
    render(<QueryClientProvider client={new QueryClient()}><Workspace /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('tab', { name: 'Politiques d\'escalade' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nouvelle politique' }));
    expect(screen.getAllByTestId('policy-step')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter un palier' }));
    expect(screen.getAllByTestId('policy-step')).toHaveLength(2);
  });
});

describe('locales & conformité', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  const has = (o: unknown, p: string) => [p, `${p}_one`, `${p}_other`].some((q) => q.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined);
  it('FR et EN ont exactement les mêmes clés', () => expect(keys(fr).sort()).toEqual(keys(en).sort()));
  it('aucune couleur hexadécimale en dur', () => { for (const f of walk(__dirname)) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/); });
  it('les clés statiques t(\'…\') existent', () => {
    const missing: string[] = [];
    for (const f of walk(__dirname)) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1]!)) missing.push(`${f}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('les clés dynamiques existent (sévérités, statuts, chronologie, jours, erreurs serveur)', () => {
    for (const k of ['critical', 'warning', 'info']) expect(fr.severity).toHaveProperty(k);
    for (const k of ['open', 'acknowledged', 'suppressed', 'resolved', 'correlated']) expect(fr.status).toHaveProperty(k);
    for (const k of ['created', 'occurrence', 'severity', 'correlated', 'parent_resolved', 'notified', 'escalated', 'acknowledged', 'note', 'snoozed', 'maintenance', 'reopened', 'resolved']) expect(fr.timeline).toHaveProperty(k);
    for (const k of ['active', 'scheduled', 'ended', 'disabled']) expect(fr.maintenance.state).toHaveProperty(k);
    for (const k of ['incident_not_found', 'incident_not_active', 'invalid_maintenance', 'invalid_policy', 'maintenance_not_found', 'policy_not_found']) expect(fr.errors).toHaveProperty(k);
    expect(Object.keys(fr.maintenance.day)).toHaveLength(7);
  });
});
