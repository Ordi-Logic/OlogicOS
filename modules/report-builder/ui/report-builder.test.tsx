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

  it('Bibliothèque : un modèle existant, ouvert puis enregistré sans changement, ne renvoie aucun champ géré par le serveur', async () => {
    const stored = { ...tpl(), createdAt: '2026-12-16T03:46:00.000Z', updatedAt: '2026-12-16T03:46:00.000Z', createdBy: 'admin' };
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => (url.endsWith('/templates') && !init?.method ? [stored] : base(url, init)));
    const Workspace = (await import('./Workspace')).default;
    render(<Workspace />);
    fireEvent.click(within(await screen.findByTestId('rb-template-card')).getByText(fr.library.edit));
    fireEvent.click(await screen.findByText(fr.builder.save));
    const put = () => apiFetch.mock.calls.find(([, init]) => (init as { method?: string } | undefined)?.method === 'PUT');
    await waitFor(() => expect(put()).toBeTruthy());
    expect(put()![0]).toContain('/templates/t1');
    // Liste blanche de `validateTemplate` côté serveur (moins `id`, porté par l'URL) : toute autre clé vaut un 400.
    expect(Object.keys((put()![1] as { json: object }).json).sort()).toEqual(['branding', 'category', 'description', 'favorite', 'name', 'schedule', 'sections']);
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

describe('Section base de données', () => {
  const full = {
    source: { moduleId: 'postgres-manager' as const, instanceId: 'pg1', database: 'ventes' },
    query: { mode: 'table' as const, schema: 'public', name: 'factures', whereFilters: [] },
    columns: [{ field: 'region', label: 'Région', format: 'text' as const }, { field: 'total', label: 'Total', format: 'currency' as const }],
    groupBy: [], aggregations: [{ field: 'total', operation: 'sum' as const, label: 'CA' }], sortBy: [], summaryOnly: false, maxRows: 5000,
  };
  const dataDoc: Doc = { ...doc, blocks: [{ id: 'd1', n: 1, title: 'ventes', kind: 'data-table', empty: false, notes: [],
    columns: [{ label: 'Région', align: 'left', width: 1 }, { label: 'Total', align: 'right', width: 1 }],
    rows: [{ t: 'group', level: 0, text: 'Région : Nord', pageBreak: false }, { t: 'row', cells: [{ text: 'Nord', tone: null }, { text: '10', tone: null }] }, { t: 'subtotal', level: 0, label: 'Sous-total Nord', span: 1, cells: ['10'] },
      { t: 'group', level: 0, text: 'Région : Sud', pageBreak: true }, { t: 'row', cells: [{ text: 'Sud', tone: null }, { text: '5', tone: null }] }, { t: 'total', level: 0, label: 'Total général', span: 1, cells: ['15'] }] }] };
  const mockDb = (preview: () => unknown = () => dataDoc) => {
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, init?: { method?: string; json?: { detect?: boolean } }) => {
      if (url.endsWith('/db-sources')) return [{ moduleId: 'postgres-manager', engine: 'PostgreSQL', modes: ['table', 'sql'], instanceId: 'pg1', name: 'Prod', status: 'ok' }];
      if (url.includes('/schema?')) return url.includes('name=factures') ? { fields: [{ name: 'region', type: 'text' }, { name: 'total', type: 'numeric' }, { name: 'vendeur', type: 'text' }] }
        : url.includes('database=ventes') ? { objects: [{ schema: 'public', name: 'factures', kind: 'table' }] } : { databases: ['ventes'] };
      if (url.endsWith('/db-sources/preview')) return init?.json?.detect ? { fields: ['client', 'montant'] } : preview();
      return base(url, init);
    });
  };
  const mount = async (config: unknown) => {
    const { default: Editor } = await import('./DatabaseSectionEditor');
    const onChange = vi.fn();
    render(<Editor instanceId="r1" config={config as never} lang="fr" onChange={onChange} />);
    return onChange;
  };

  it('complétude : source, requête, colonnes et synthèse seule', async () => {
    const { isDatabaseConfigComplete: ok, emptyDatabaseConfig } = await import('./DatabaseSectionEditor');
    expect(ok(emptyDatabaseConfig())).toBe(false);
    expect(ok(full)).toBe(true);
    expect(ok({ ...full, columns: [] })).toBe(false);
    expect(ok({ ...full, summaryOnly: true })).toBe(false);
    expect(ok({ ...full, query: { mode: 'sql', sql: 'DELETE FROM x' } })).toBe(false);
    expect(ok({ ...full, query: { mode: 'aggregate', collection: 'c', aggregationPipeline: '{' } })).toBe(false);
  });

  it('étapes : badge moteur, colonnes détectées depuis le schéma, ajout et réordonnancement', async () => {
    mockDb();
    const onChange = await mount(full);
    expect((await screen.findByTestId('rb-db-engine')).textContent).toBe('PostgreSQL');
    fireEvent.click(await screen.findByLabelText(/vendeur/));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ columns: [...full.columns, { field: 'vendeur', label: 'vendeur', format: 'text' }] }));
    fireEvent.click(screen.getByLabelText(`${fr.builder.moveDown} : region`));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ columns: [full.columns[1], full.columns[0]] }));
    fireEvent.click(screen.getByText(fr.db.addGroup));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ groupBy: [{ field: 'region', label: 'Région' }] }));
  });

  it('glisser-déposer : seule la ligne de titre est une poignée, les champs restent sélectionnables à la souris', async () => {
    mockDb();
    const { default: Builder } = await import('./Builder');
    render(<Builder instanceId="r1" editing={null} lang="fr" onSaved={() => undefined} onCancel={() => undefined} initial={tpl({ sections: [{ id: 'b', type: 'database_query_report', config: full }, { id: 'a', type: 'text-notes', config: { markdown: 'x' } }] })} />);
    fireEvent.click(within(screen.getByTestId('rb-panel-sections')).getByText(fr.builder.sections));
    await screen.findByTestId('rb-db-engine');
    const sections = screen.getByTestId('rb-sections');
    const fields = sections.querySelectorAll('input:not([type="checkbox"]), select, textarea');
    expect(fields.length).toBeGreaterThan(5);
    for (const f of fields) expect(f.closest('[draggable="true"]'), f.outerHTML).toBeNull();

    // Colonnes : poignée de la 1re, déposée sur la carte de la 2e.
    const cards = () => [...screen.getByTestId('rb-db-columns').querySelectorAll(':scope > li')].slice(0, 2);
    fireEvent.dragStart(cards()[0]!.querySelector('[draggable="true"]')!);
    fireEvent.drop(cards()[1]!);
    expect((cards()[0]!.querySelector('input:not([type])') as HTMLInputElement).value).toBe('Total');

    // Sections : poignée de la 2e, déposée sur une colonne de la 1re (le dépôt doit remonter jusqu'à la section).
    const items = () => [...sections.querySelectorAll(':scope > li')];
    fireEvent.dragStart(items()[1]!.querySelector('[draggable="true"]')!);
    fireEvent.drop(cards()[0]!);
    expect(items()[0]!.textContent).toContain(fr.blocks['text-notes']);
  });

  it('colonne sélectionnée : un clic sur l’en-tête ne la retire pas, seule la case le fait', async () => {
    mockDb();
    const onChange = await mount(full);
    const header = screen.getByTestId('rb-db-columns').querySelector('[draggable="true"]') as HTMLElement;
    fireEvent.click(within(header).getByText('region'));
    fireEvent.click(header);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(header).getByRole('checkbox', { name: 'region' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ columns: [full.columns[1]] }));
  });

  it('supprimer un calcul recale les tris de groupes qui le référencent', async () => {
    mockDb();
    const onChange = await mount({ ...full, aggregations: [full.aggregations[0], { field: '*', operation: 'count', label: 'N' }],
      groupBy: [{ field: 'region', label: 'R', sortByAggregation: { index: 1, direction: 'desc' } }, { field: 'vendeur', label: 'V', sortByAggregation: { index: 0, direction: 'desc' } }] });
    const row = screen.getAllByLabelText(fr.db.aggOperation)[0]!.parentElement!;
    fireEvent.click(within(row).getByLabelText(fr.builder.remove));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ groupBy: [{ field: 'region', label: 'R', sortByAggregation: { index: 0, direction: 'desc' } }, { field: 'vendeur', label: 'V' }] }));
  });

  it('aperçu : uniquement au clic, rendu groupé avec saut de page', async () => {
    mockDb();
    await mount(full);
    await screen.findByTestId('rb-db-engine');
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/db-sources/preview'), expect.anything());
    fireEvent.click(screen.getByText(fr.db.preview));
    const out = await screen.findByTestId('rb-db-preview');
    expect(out.querySelectorAll('table')).toHaveLength(2);
    expect(out.querySelector('table.rb-brk')).toBeTruthy();
    expect(within(out).getByText('Total général')).toBeTruthy();
  });

  it('mode SQL : « Détecter les colonnes » propose les colonnes du résultat', async () => {
    mockDb();
    await mount({ ...full, query: { mode: 'sql', sql: 'SELECT client, montant FROM f' }, columns: [], aggregations: [] });
    fireEvent.click(await screen.findByText(fr.db.detect));
    expect(await screen.findByLabelText('montant')).toBeTruthy();
  });

  it('échec de la base : message traduit à partir du code', async () => {
    mockDb(() => { throw Object.assign(new Error('x'), { body: { error: 'AUTH' } }); });
    await mount(full);
    fireEvent.click(screen.getByText(fr.db.preview));
    expect((await screen.findByRole('alert')).textContent).toBe(fr.db.errors.AUTH);
  });

  it('constructeur : une section incomplète est exclue de l’aperçu automatique et bloque l’enregistrement', async () => {
    mockDb();
    const { default: Builder } = await import('./Builder');
    render(<Builder instanceId="r1" editing={null} lang="fr" onSaved={() => undefined} onCancel={() => undefined} initial={tpl({ sections: [{ id: 'a', type: 'text-notes', config: { markdown: 'x' } }, { id: 'b', type: 'database_query_report', config: {} }] })} />);
    expect(await screen.findByText(fr.db.unfinished)).toBeTruthy();
    expect((screen.getByText(fr.builder.save).closest('button') as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringMatching(/\/preview$/), expect.objectContaining({ method: 'POST' })), { timeout: 3000 });
    const call = apiFetch.mock.calls.find(([u]) => /\/preview$/.test(String(u)))!;
    expect(JSON.stringify(call[1])).not.toContain('database_query_report');
  });

  it('Archives : export CSV proposé quand le rapport contient un tableau de données', async () => {
    mockDb();
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, init?: object) => (url.includes('/document') ? dataDoc : base(url, init)));
    apiDownload.mockResolvedValue({ blob: new Blob(['x']), filename: 'r.csv' });
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
    const Workspace = (await import('./Workspace')).default;
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.archives }));
    fireEvent.click(await screen.findByText(/planifié/));
    fireEvent.click(await screen.findByText(fr.archives.csv));
    await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(expect.stringContaining('/export/csv?lang=fr&section=d1')));
  });
});
