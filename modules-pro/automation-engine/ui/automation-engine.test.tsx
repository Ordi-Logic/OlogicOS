import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import Widget from './Widget';
import Workspace from './Workspace';
import type { Catalog, Rule, Run } from './api';

const apiFetch = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  useInstances: () => ({ data: [{ id: 'i1', name: 'Proxmox-A', enabled: true, status: 'ok', config: {} }] }),
}));

const catalog: Catalog = {
  events: [{ moduleId: 'server-oob', type: 'server-oob.thermal-warning', sample: { tempC: 41, thresholdC: 35 } }, { moduleId: 'truenas', type: 'truenas.pool-degraded', sample: null }],
  tools: [
    { name: 'proxmox_ve_guest_power', moduleId: 'proxmox-ve', description: 'Alimentation', readOnly: false, destructive: true, inputSchema: { required: ['node', 'action'], properties: { instanceId: { type: 'string' }, node: { type: 'string' }, vmid: { type: 'integer' }, action: { type: 'string', enum: ['start', 'shutdown'] } } } },
    { name: 'truenas_list_alerts', moduleId: 'truenas', description: 'Alertes', readOnly: true, destructive: false, inputSchema: { properties: {} } },
  ],
};
const rule = (over: Partial<Rule> = {}): Rule => ({
  id: 'r1', name: 'Alerte rack', description: 'desc', enabled: true, category: 'thermal', tags: [], pinned: false, cooldownSec: 60, maxExecutionsPerHour: 10, executionDepthLimit: 3,
  trigger: { type: 'module_event', eventType: 'server-oob.thermal-warning' }, conditions: { operator: 'AND', items: [] },
  actions: [{ stepId: 's1', name: 'Arrêt', type: 'mcp_tool', onError: 'stop', toolName: 'proxmox_ve_guest_power', instanceId: 'i1', arguments: { node: 'pve' } }],
  stats: { runs: 4, lastRunAt: null, lastStatus: 'success' }, ...over,
});
const dry: Run = { _id: 'd1', ruleId: 'r1', ruleName: 'Alerte rack', dryRun: true, depth: 0, status: 'dry_run', startedAt: '2026-01-01T00:00:00Z', trigger: { type: 'manual', eventType: 'server-oob.thermal-warning', payload: {} }, steps: [{ stepId: 's1', name: 'Arrêt', type: 'mcp_tool', status: 'would_run', input: { node: 'pve' } }] };
let rules: Rule[] = [];

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:automation-engine', fr, true, true);
  i18n.addResourceBundle('en', 'mod:automation-engine', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  rules = [rule()];
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string, init?: { method?: string; json?: unknown }) => {
    if (url.endsWith('/summary')) return { activeRules: 1, totalRules: 2, runs24h: { success: 5, partial: 1, failed: 1 }, lastRun: { id: 'x', ruleName: 'Alerte rack', status: 'success', startedAt: '2026-01-01T10:00:00Z' }, pinned: [{ id: 'm1', name: 'Arrêt urgence', destructive: true }] };
    if (url.endsWith('/catalog')) return catalog;
    if (url.endsWith('/rules') && !init?.method) return rules;
    if (url.endsWith('/dry-run')) return dry;
    if (url.includes('/runs')) return [];
    if (url.endsWith('/blueprints')) return [{ id: 'rack-temperature', category: 'thermal', icon: 'x', needs: ['url'], confirmOnEnable: false }];
    return { rule: rule({ id: 'new' }), runId: 'run1' };
  });
});

describe('locales & conformité', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  it('FR et EN ont exactement les mêmes clés', () => expect(keys(fr).sort()).toEqual(keys(en).sort()));
  it('aucune couleur hexadécimale en dur', () => { for (const f of walk(__dirname)) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/); });
  it('les clés statiques t(\'…\') existent', () => {
    const has = (o: unknown, p: string) => p.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined;
    const missing: string[] = [];
    for (const f of walk(__dirname)) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1]!)) missing.push(`${f}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('les clés dynamiques existent (statuts, types, opérateurs, catégories, modèles, erreurs serveur)', () => {
    for (const k of ['success', 'partial', 'failed', 'skipped_cooldown', 'skipped_rate_limit', 'skipped_depth', 'skipped_condition', 'dry_run', 'interrupted', 'running']) expect(fr.status).toHaveProperty(k);
    for (const k of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'startsWith', 'endsWith', 'in', 'exists']) expect(fr.condition.op).toHaveProperty(k);
    for (const k of ['energy', 'thermal', 'security', 'maintenance', 'network', 'custom']) expect(fr.category).toHaveProperty(k);
    for (const k of ['rack-temperature', 'unknown-device', 'nightly-maintenance', 'safe-emergency-shutdown']) expect(fr.blueprints).toHaveProperty(k);
    for (const k of ['invalid_rule', 'rule_incomplete', 'unknown_tool', 'placeholder', 'blocked_host', 'confirmation_required']) expect(fr.errors).toHaveProperty(k);
  });
});

describe('Widget', () => {
  it('affiche règles actives, succès/erreurs 24 h, dernière exécution et macros épinglées avec confirmation', async () => {
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByText(/1 \/ 2 règles actives/)).toBeTruthy();
    expect(screen.getByText('5')).toBeTruthy();
    expect(screen.getByText('Alerte rack')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Arrêt urgence' }));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/run'), expect.anything()); // destructif : confirmation d'abord
    fireEvent.click(screen.getByRole('button', { name: /Lancer « Arrêt urgence » \?/ }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/automation-engine/rules/m1/run', expect.objectContaining({ method: 'POST' })));
  });
});

describe('Workspace', () => {
  it('liste les règles avec badges déclencheur → modules cibles, simulation et exécution', async () => {
    render(<Workspace />);
    const row = await screen.findByTestId('rule-row');
    expect(within(row).getByText('Alerte rack')).toBeTruthy();
    expect(within(row).getByText(/Événement de module · server-oob.thermal-warning/)).toBeTruthy();
    expect(within(row).getByText('proxmox-ve')).toBeTruthy();
    expect(within(row).getByRole('switch', { checked: true })).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Simuler (Dry Run)' }));
    expect(await screen.findByTestId('run-detail')).toBeTruthy();
    expect(screen.getByText('Serait exécutée')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Exécuter maintenant' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/automation-engine/rules/r1/run', expect.objectContaining({ method: 'POST' })));
  });

  it('Builder : formulaire d\'arguments généré depuis l\'inputSchema, enregistrement', async () => {
    rules = [];
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nouvelle automatisation' }));
    fireEvent.change(await screen.findByLabelText('Nom'), { target: { value: 'Ma règle' } });
    fireEvent.change(screen.getByLabelText('Type d\'étape'), { target: { value: 'mcp_tool' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter l\'étape' }));
    const card = screen.getByTestId('step-card');
    fireEvent.change(within(card).getByLabelText('Module'), { target: { value: 'proxmox-ve' } });
    fireEvent.change(within(card).getByLabelText('Outil'), { target: { value: 'proxmox_ve_guest_power' } });
    expect(within(card).getByLabelText(/^node/)).toBeTruthy(); // champs générés ; instanceId géré à part
    expect(within(card).getByLabelText(/^vmid/)).toBeTruthy();
    expect(within(card).queryByLabelText(/^instanceId/)).toBeNull();
    expect(within(card).getByText('destructif')).toBeTruthy();
    fireEvent.change(within(card).getByLabelText(/^node/), { target: { value: 'pve' } });
    fireEvent.change(within(card).getByLabelText(/^vmid/), { target: { value: '101' } });
    fireEvent.change(within(card).getByLabelText(/^action/), { target: { value: 'shutdown' } });
    fireEvent.change(within(card).getByLabelText('Instance'), { target: { value: '{{trigger.instanceId}}' } });
    // variable insérée depuis le payload d'exemple
    fireEvent.change(screen.getByLabelText('Événement'), { target: { value: 'server-oob.thermal-warning' } });
    expect(screen.getByTestId('sample').textContent).toContain('tempC');
    fireEvent.change(within(card).getByLabelText('Insérer une variable dans node'), { target: { value: '{{trigger.payload.tempC}}' } });
    expect((within(card).getByLabelText(/^node/) as HTMLInputElement).value).toBe('pve{{trigger.payload.tempC}}');
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      const call = apiFetch.mock.calls.find((c) => c[0] === '/api/modules/automation-engine/rules' && c[1]?.method === 'POST');
      expect(call).toBeTruthy();
      const body = call![1].json;
      expect(body.name).toBe('Ma règle');
      expect(body.actions[0]).toMatchObject({ type: 'mcp_tool', toolName: 'proxmox_ve_guest_power', instanceId: '{{trigger.instanceId}}', arguments: { vmid: 101, action: 'shutdown' } });
    });
  });

  it('Modèles : clonage avec la langue courante', async () => {
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Modèles' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cloner' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/automation-engine/blueprints/rack-temperature/clone', expect.objectContaining({ json: { lang: 'fr' } })));
  });

  it('bascule FR → EN', async () => {
    await getI18n().changeLanguage('en');
    render(<Workspace />);
    expect(await screen.findByRole('tab', { name: 'My automations' })).toBeTruthy();
    await getI18n().changeLanguage('fr');
  });
});
