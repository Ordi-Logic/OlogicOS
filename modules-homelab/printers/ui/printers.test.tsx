import { describe, expect, it, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './usePrinters';

const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ts: Date.parse('2026-01-01T10:00:00Z'), name: 'Compta', host: '10.0.0.5', location: 'Comptabilité', webUrl: 'http://10.0.0.5', printEnabled: true, status: 'ok', state: 'toner', error: null,
  model: 'HP LaserJet M404', serial: 'SN1', protocol: 'snmp', protocolLabel: 'SNMPv2c', printerState: 'idle', errors: ['lowToner'], lcd: ['Toner bas noir'], pageCount: 12345, lowPct: 15,
  supplies: [
    { index: '1.1', kind: 'toner', color: 'black', description: 'Black Toner', pct: 10, state: 'known' }, { index: '1.2', kind: 'toner', color: 'cyan', description: 'Cyan Toner', pct: null, state: 'ok' },
    { index: '1.3', kind: 'toner', color: 'magenta', description: 'Magenta Toner', pct: 80, state: 'known' }, { index: '1.4', kind: 'toner', color: 'yellow', description: 'Yellow Toner', pct: 60, state: 'known' },
    { index: '1.5', kind: 'waste', color: 'other', description: 'Waste box', pct: 90, state: 'known', receptacle: true },
  ],
  trays: [{ index: '1.1', name: 'Bac 1', media: 'A4', pct: 0, empty: true }, { index: '1.2', name: 'Bac 2', media: 'A4', pct: 50, empty: false }], ...o,
});
let SNAP: Snapshot = snap();
const apiFetch = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a), useModuleEvents: () => undefined, useAuthRole: () => true, InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'p1', name: 'Imprimante Compta', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:printers', fr, true, true); i18n.addResourceBundle('en', 'mod:printers', en, true, true);
  await i18n.changeLanguage('fr');
  apiFetch.mockImplementation(async (url: string) => {
    if (url.includes('/status')) return { snapshot: SNAP };
    if (url.includes('/history')) return { samples: [{ day: '2026-01-01', pageCount: 100, supplies: [{ index: '1.1', kind: 'toner', color: 'black', pct: 50 }] }, { day: '2026-01-02', pageCount: 160, supplies: [{ index: '1.1', kind: 'toner', color: 'black', pct: 40 }] }] };
    if (url.includes('/jobs')) return { jobs: [{ id: 'j1', ts: '2026-01-01T09:00:00Z', name: 'Rapport hebdo', source: 'report', actor: 'bob', copies: 2, duplex: true, transport: 'ipp', status: 'completed', ippJobId: 7, pages: 4, code: null }] };
    return { ok: true };
  });
});

const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));

describe('conventions du projet', () => {
  it('FR et EN ont exactement les mêmes clés', () => { expect(keys(fr).sort()).toEqual(keys(en).sort()); });
  it('toutes les clés t(\'…\') littérales existent en FR et EN', () => {
    const have = new Set(keys(fr)); const missing: string[] = [];
    for (const f of walk(__dirname).filter((x) => /\.tsx?$/.test(x) && !x.endsWith('.test.tsx'))) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([a-zA-Z][\w.-]*)'/g)) if (!have.has(m[1]!)) missing.push(`${f.split('/').pop()}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    for (const f of walk(__dirname).filter((x) => /\.tsx?$/.test(x) && !x.endsWith('.test.tsx'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?![\w-])(?=[^\w]*['"`;)\s])(?<![&\w])/);
  });
  it('les événements et les états publiés ont une traduction', () => {
    const m = JSON.parse(readFileSync(join(__dirname, '../module.json'), 'utf8')) as { events: string[] };
    for (const e of m.events) expect(fr.events).toHaveProperty(e.replace('printers.', ''));
  });
});

describe('Widget', () => {
  it('affiche le modèle, la pastille, le message LCD et les barres CMJN avec pourcentages', async () => {
    SNAP = snap();
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="p1" mode="single" />);
    expect(await screen.findByTestId('pr-lcd')).toHaveTextContent('Toner bas noir');
    expect(screen.getByTestId('pr-state')).toHaveAttribute('data-state', 'toner');
    expect(screen.getByText('HP LaserJet M404')).toBeInTheDocument();
    const cmyk = screen.getByTestId('pr-cmyk');
    expect(within(cmyk).getAllByRole('meter')).toHaveLength(4); // le bac récupérateur n'est pas une encre
    expect(cmyk).toHaveTextContent('10 %'); expect(cmyk).toHaveTextContent('OK'); expect(cmyk).toHaveTextContent('80 %');
  });
  it('hors ligne : message explicite', async () => {
    SNAP = snap({ status: 'down', state: 'offline', supplies: [], lcd: [] });
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="p1" mode="single" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('injoignable');
  });
});

describe('Workspace', () => {
  it('première collecte injoignable (instantané sans tableaux) : aucune exception', async () => {
    SNAP = { ...snap({ status: 'down', state: 'offline' }), supplies: undefined, trays: undefined, lcd: undefined, errors: undefined } as unknown as typeof SNAP;
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="p1" />);
    expect(await screen.findByTestId('pr-state')).toHaveAttribute('data-state', 'offline');
  });
  it('consommables, bacs, liens, test PDF et file d\'impression', async () => {
    SNAP = snap();
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="p1" />);
    expect(await screen.findByTestId('pr-supplies')).toBeInTheDocument();
    expect(screen.getByTestId('pr-supply-1.1')).toHaveAttribute('data-pct', '10');
    expect(screen.getByTestId('pr-supply-1.5')).toHaveTextContent('90 % plein');
    expect(screen.getByTestId('pr-protocol')).toHaveTextContent('SNMPv2c');
    fireEvent.click(screen.getByTestId('pr-testpage'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/printers/p1/test-page', expect.objectContaining({ method: 'POST' })));
    expect(await screen.findByTestId('pr-msg')).toHaveTextContent('envoyée');
    fireEvent.click(screen.getByRole('tab', { name: 'Matériel & bacs' }));
    expect(screen.getByTestId('pr-weblink')).toHaveAttribute('href', 'http://10.0.0.5');
    expect(screen.getByTestId('pr-weblink')).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByTestId('pr-errors')).toHaveTextContent('Toner bas');
    expect(screen.getByTestId('pr-trays')).toHaveTextContent('Vide');
    fireEvent.click(screen.getByRole('tab', { name: 'File & historique' }));
    const job = await screen.findByTestId('pr-job');
    expect(job).toHaveAttribute('data-status', 'completed'); expect(job).toHaveTextContent('Rapport hebdo'); expect(job).toHaveTextContent('IPP #7');
  });
  it('bouton test PDF désactivé si l\'impression est désactivée sur l\'instance', async () => {
    SNAP = snap({ printEnabled: false });
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="p1" />);
    expect(await screen.findByTestId('pr-testpage')).toBeDisabled();
  });
});
