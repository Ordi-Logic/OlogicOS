import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Doc, Template } from './types';

const apiFetch = vi.fn();
const apiDownload = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  apiDownload: (...a: unknown[]) => apiDownload(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  IntegrationPicker: () => null,
  useWorkspaceHandoff: () => undefined,
  useOpenWorkspace: () => vi.fn(),
  useInstances: () => ({ data: [{ id: 'r1', name: 'Reports', enabled: true, status: 'ok', config: {} }] }),
}));

const tpl = (over: Partial<Template> = {}): Template => ({
  id: 't1', name: { fr: 'Audit', en: 'Audit' }, description: 'd', category: 'infrastructure', favorite: true,
  branding: { title: { fr: 'Audit', en: 'Audit' }, subtitle: { fr: '', en: '' }, logo: 'default', orientation: 'portrait', format: 'A4', toc: true, footerPagination: true },
  sections: [{ id: 'a', type: 'text-notes', config: { markdown: 'x' } }],
  schedule: { enabled: true, frequency: 'weekly', dayOfWeek: 1, dayOfMonth: 1, hour: 6, periodDays: 7 }, ...over,
});
const t = (k: string) => k;
const PRINTERS = [{ instanceId: 'prn1', name: 'Imprimante secrétariat', location: 'Secrétariat RDC', state: 'ready', ready: true, printEnabled: true }, { instanceId: 'prn2', name: 'Imprimante compta', location: null, state: 'offline', ready: false, printEnabled: true }];
const doc: Doc = {
  meta: { lang: 'fr', title: 'Audit mensuel', subtitle: '', organization: 'Ordi-Logic', logo: null, orientation: 'landscape', format: 'Letter', toc: true, footerPagination: true, generatedAt: 'x', generatedBy: 'admin', periodText: 'a → b', archiveId: 'a1',
    t: { toc: 'Sommaire', generated: 'Généré le', period: 'Période', by: 'par', none: 'Aucun', noData: 'Aucune donnée', min: 'Min', avg: 'Moy', max: 'Max', last: 'Dernier', severity: { warning: 'W', error: 'E', critical: 'C' }, archive: 'Archive' } },
  blocks: [
    { id: 'k', n: 1, title: 'KPI', kind: 'kpi', items: [{ label: 'VMs', value: '12', unavailable: false }, { label: 'CPU', value: '—', unavailable: true }] },
    { id: 'u', n: 2, title: 'Backups', kind: 'unavailable', message: 'Source temporairement indisponible' },
    { id: 'c', n: 3, title: 'Graph', kind: 'chart', partial: '', xLabels: [{ x: 10, text: 'a' }], yLabels: [{ y: 20, text: '0' }], legend: [{ label: 'CPU', unit: '%', min: '1', avg: '2', max: '3', last: '3', error: null }],
      geo: { width: 640, height: 220, plot: { x: 44, y: 10, w: 586, h: 188 }, yTicks: [{ v: 0, y: 20 }], xTicks: [{ t: 0, x: 10 }], lines: [{ index: 0, label: 'CPU', unit: '%', segments: [[[44, 100], [300, 50]]] }] } },
    { id: 't', n: 4, title: 'Table', kind: 'table', columns: [{ label: 'Nom', type: 'text' }, { label: 'État', type: 'status' }], rows: [[{ text: 'vm1', tone: null }, { text: 'down', tone: 'danger' }]], total: 1, note: '' },
  ],
};

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:report-builder', fr, true, true);
  i18n.addResourceBundle('en', 'mod:report-builder', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  apiFetch.mockReset(); apiDownload.mockReset();
  apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url.endsWith('/templates') && !init?.method) return [tpl()];
    if (url.endsWith('/presets')) return [{ ...tpl(), presetId: 'p1', name: { fr: 'Audit Mensuel', en: 'Monthly audit' } }];
    if (url.endsWith('/sources')) return [{ id: 'proxmox-guests', moduleId: 'proxmox-ve', label: { fr: 'VMs', en: 'VMs' }, columns: [{ key: 'name', label: { fr: 'Nom', en: 'Name' }, type: 'text' }], kpis: [{ key: 'guestsTotal', label: { fr: 'Total', en: 'Total' }, unit: '' }, { key: 'guestsRunning', label: { fr: 'Actifs', en: 'Running' }, unit: '' }] }];
    if (url.endsWith('/printers')) return PRINTERS;
    if (url.endsWith('/print')) return { kind: 'print', instanceId: 'prn1', ok: true };
    if (url.endsWith('/metric-sources')) return [];
    if (url.endsWith('/logo')) return { dataUri: null };
    if (url.includes('/archives?')) return [{ id: 'a1', templateId: 't1', generatedAt: new Date().toISOString(), generatedBy: 'admin', periodStart: '', periodEnd: '', trigger: 'schedule', status: 'degraded', templateSnapshot: { name: { fr: 'Audit', en: 'Audit' } } }];
    if (url.includes('/document')) return doc;
    if (url.endsWith('/overview')) return { recent: [{ id: 'a1', templateId: 't1', generatedAt: new Date().toISOString(), generatedBy: 'x', periodStart: '', periodEnd: '', trigger: 'manual', status: 'ok', templateSnapshot: { name: { fr: 'Audit', en: 'Audit' } } }], favorites: [{ id: 't1', name: { fr: 'Audit', en: 'Audit' } }], upcoming: [{ templateId: 't1', name: { fr: 'Audit', en: 'Audit' }, at: new Date(Date.now() + 86_400_000).toISOString() }] };
    if (url.endsWith('/preview')) return doc;
    return {};
  });
});
afterEach(cleanup);

describe('locales & conventions', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.(tsx?|css)$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  it('FR et EN : mêmes clés', () => expect(keys(fr).sort()).toEqual(keys(en).sort()));
  it('aucune couleur hexadécimale en dur (TSX + CSS)', () => { for (const f of walk(__dirname)) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/); });
  it('clés t(...) statiques présentes', () => {
    const has = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined;
    const missing: string[] = [];
    for (const f of walk(__dirname).filter((x) => x.endsWith('.tsx'))) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1])) missing.push(`${f}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('clés dynamiques présentes', () => {
    const has = (o: Record<string, unknown>, ks: string[]) => ks.forEach((k) => expect(o).toHaveProperty(k));
    has(fr.categories, ['infrastructure', 'security-network', 'backup-compliance', 'energy-ops', 'executive']);
    has(fr.blocks, ['executive-summary', 'kpi-grid', 'module-table', 'chart-block', 'alerts-digest', 'text-notes']);
    has(fr.library.periods, ['1', '7', '30', 'custom']); has(fr.builder.days, ['0', '1', '2', '3', '4', '5', '6']);
    has(fr.print.state, ['ready', 'printing', 'toner', 'error', 'offline', 'unknown']); has(fr.print.error, ['PRINTER_BLOCKED', 'OFFLINE', 'PRINTERS_UNAVAILABLE', 'PRINT_FAILED']);
    has(fr.builder.frequency, ['daily', 'weekly', 'monthly']); has(fr.archives.trigger, ['manual', 'schedule', 'mcp']);
  });
  it("le CSS d'impression masque l'interface et bascule en clair", () => {
    const css = readFileSync(join(__dirname, 'print.css'), 'utf8');
    expect(css).toMatch(/@media print[\s\S]*body > \*:not\(#rb-print-root\)\s*\{\s*display:\s*none/);
    expect(css).toMatch(/\.rb-paper[\s\S]*background:\s*white/);
    expect(css).toMatch(/break-inside:\s*avoid/);
  });
});

describe('Paper', () => {
  it('rend KPI, encart « indisponible », graphique SVG et tableau', async () => {
    const { Paper } = await import('./Paper');
    const { container } = render(<Paper doc={doc} />);
    expect(screen.getByTestId('rb-paper')).toBeTruthy();
    expect(screen.getByTestId('rb-unavailable').textContent).toBe('Source temporairement indisponible');
    expect(container.querySelector('svg polyline')).toBeTruthy();
    expect(within(container.querySelector('table') as HTMLElement).getByText('down').className).toContain('rb-danger');
  });
  it('PrintPortal : copie montée dans <body> avec @page selon format/orientation', async () => {
    const { PrintPortal } = await import('./Paper');
    const { unmount } = render(<PrintPortal doc={doc} />);
    const root = document.getElementById('rb-print-root');
    expect(root?.parentElement).toBe(document.body);
    expect(root?.querySelector('style')?.textContent).toContain('size:Letter landscape');
    unmount();
    expect(document.getElementById('rb-print-root')).toBeNull();
  });
});

describe('Workspace', () => {
  it('Bibliothèque : modèle, modèle prédéfini et génération avec choix de période', async () => {
    const Workspace = (await import('./Workspace')).default;
    render(<Workspace />);
    await screen.findByTestId('rb-template-card');
    await screen.findByTestId('rb-preset-card');
    fireEvent.click(within(screen.getByTestId('rb-template-card')).getByText(fr.library.generate));
    const form = screen.getByTestId('rb-generate-form');
    fireEvent.click(within(form).getByText(fr.library.periods.custom));
    expect(within(form).getByLabelText(fr.library.from)).toBeTruthy();
    fireEvent.click(within(form).getByText(fr.library.periods['30']));
    fireEvent.click(within(form).getByText(fr.library.generate));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/templates/t1/generate'), expect.objectContaining({ method: 'POST', json: expect.objectContaining({ periodDays: 30 }) })));
  });

  it('Archives : visionneuse, impression native et exports téléchargés avec authentification', async () => {
    const Workspace = (await import('./Workspace')).default;
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    apiDownload.mockResolvedValue({ blob: new Blob(['x']), filename: 'r.pdf' });
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.archives }));
    fireEvent.click(await screen.findByText(/planifié/));
    await screen.findAllByTestId('rb-paper');
    fireEvent.click(screen.getByText(fr.archives.print));
    expect(print).toHaveBeenCalled();
    fireEvent.click(screen.getByText(fr.archives.pdf));
    await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(expect.stringContaining('/archives/a1/export/pdf')));
    fireEvent.click(screen.getByText(fr.archives.md));
    await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(expect.stringContaining('/export/md')));
  });

  it('Archives : bouton « Imprimer sur une imprimante réseau », statut live, envoi en 1 clic avec options', async () => {
    const Workspace = (await import('./Workspace')).default;
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.archives }));
    fireEvent.click(await screen.findByText(/planifié/));
    await screen.findAllByTestId('rb-paper');
    fireEvent.click(await screen.findByTestId('rb-print-toggle'));
    const sel = (await screen.findByTestId('rb-print-printer')) as HTMLSelectElement;
    expect(sel.value).toBe('prn1'); // première imprimante prête présélectionnée
    expect(within(sel).getByText(/Imprimante secrétariat — Secrétariat RDC · Prête/)).toBeInTheDocument();
    expect(within(sel).getByText(/Imprimante compta · Hors ligne/)).toBeInTheDocument();
    const fields = screen.getByTestId('rb-print-fields');
    fireEvent.change(within(fields).getByRole('spinbutton'), { target: { value: '99' } }); // borné à 10
    fireEvent.click(screen.getByTestId('rb-print-send'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/archives/a1/print'), expect.objectContaining({ method: 'POST', json: expect.objectContaining({ printerInstanceId: 'prn1', copies: 10, duplex: true, colorMode: 'auto' }) })));
    expect(await screen.findByTestId('rb-print-msg')).toHaveTextContent(fr.archives.printOk);
  });

  it('Archives : échec d\'impression affiché avec un message clair (imprimante bloquée)', async () => {
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => (url.endsWith('/print') ? { kind: 'print', instanceId: 'prn1', ok: false, code: 'PRINTER_BLOCKED' } : base(url, init)));
    const Workspace = (await import('./Workspace')).default;
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.archives }));
    fireEvent.click(await screen.findByText(/planifié/));
    await screen.findAllByTestId('rb-paper');
    fireEvent.click(await screen.findByTestId('rb-print-toggle'));
    fireEvent.click(await screen.findByTestId('rb-print-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(fr.print.error.PRINTER_BLOCKED);
  });

  it('Livraison : section « Impression automatique » alimentée par les imprimantes actives', async () => {
    const DeliveryPanel = (await import('./DeliveryPanel')).default;
    const onChange = vi.fn();
    render(<DeliveryPanel instanceId="r1" value={null} onChange={onChange} />);
    const box = await screen.findByLabelText(fr.delivery.printEnable);
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ print: { printerInstanceId: 'prn1', copies: 1, duplex: true, colorMode: 'auto' } }));
  });

  it('Livraison : section masquée quand aucune imprimante n\'est disponible', async () => {
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => (url.endsWith('/printers') ? [] : base(url, init)));
    const DeliveryPanel = (await import('./DeliveryPanel')).default;
    render(<DeliveryPanel instanceId="r1" value={null} onChange={vi.fn()} />);
    await screen.findByTestId('rb-delivery');
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/printers')));
    expect(screen.queryByTestId('rb-delivery-print')).toBeNull();
  });

  it('Constructeur : ajout, réordonnancement et suppression de blocs, aperçu en direct', async () => {
    const Builder = (await import('./Builder')).default;
    const { emptyTemplate } = await import('./Builder');
    const init = { ...emptyTemplate(), name: { fr: 'A', en: 'A' } };
    render(<Builder instanceId="r1" initial={init} editing={null} lang="fr" onSaved={() => undefined} onCancel={() => undefined} />);
    fireEvent.click(within(screen.getByTestId('rb-panel-sections')).getByText(fr.builder.sections));
    expect(screen.getByTestId('rb-panel-info').querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByText(`+ ${fr.blocks['text-notes']}`));
    fireEvent.click(screen.getByText(`+ ${fr.blocks['alerts-digest']}`));
    const names = () => within(screen.getByTestId('rb-sections')).getAllByRole('listitem').map((li) => li.querySelector('button')?.textContent ?? '');
    expect(names()).toHaveLength(3);
    const before = names();
    fireEvent.click(within(screen.getByTestId('rb-sections')).getAllByLabelText(fr.builder.moveUp)[2]);
    expect(names()[1]).toContain(fr.blocks['alerts-digest']);
    expect(names()[2]).toContain(fr.blocks['text-notes']);
    expect(before[1]).toContain(fr.blocks['text-notes']);
    fireEvent.click(within(screen.getByTestId('rb-sections')).getAllByLabelText(fr.builder.remove)[0]);
    expect(names()).toHaveLength(2);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/preview'), expect.anything()), { timeout: 3000 });
    await screen.findByTestId('rb-paper');
  });
});

describe('Widget', () => {
  it('derniers rapports (Ouvrir / PDF), favoris « Générer maintenant » et prochains rapports', async () => {
    const Widget = (await import('./Widget')).default;
    apiDownload.mockResolvedValue({ blob: new Blob(['x']), filename: 'r.pdf' });
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
    render(<Widget instanceId="r1" mode="single" />);
    await screen.findByText(fr.widget.recent);
    expect(screen.getByText(fr.widget.upcoming)).toBeTruthy();
    fireEvent.click(screen.getByText(fr.archives.pdf));
    await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(expect.stringContaining('/archives/a1/export/pdf')));
    fireEvent.click(screen.getByText(new RegExp(fr.widget.generateNow)));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/templates/t1/generate'), expect.objectContaining({ method: 'POST' })));
  });
});
void t;
