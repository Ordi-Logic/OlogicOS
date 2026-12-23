import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import manifest from '../module.json';
import type { Catalog, CatalogModule } from './api';

const apiFetch = vi.fn(); let ADMIN = true;
let onProgress: ((e: Record<string, unknown>) => void) | null = null;
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a), useAuthRole: () => ADMIN, useOpenWorkspace: () => vi.fn(),
  useModuleBatchProgress: (fn: typeof onProgress) => { onProgress = fn; },
}));
const { default: Workspace } = await import('./Workspace');

const mod = (id: string, o: Partial<CatalogModule> = {}): CatalogModule => ({
  id, edition: 'homelab', required: false, name: { fr: `Nom ${id}`, en: id }, description: { fr: '', en: '' }, category: 'x', singleton: false, interactions: [], dependencies: [],
  installed: { version: '1.0.0', error: false }, available: { version: '1.0.0', minCoreVersion: null }, compatible: true, updateAvailable: false, local: false, instances: 0, ...o,
});
const CAT: Catalog = {
  coreVersion: '0.22.0', blocked: null, running: null, editions: [{ edition: 'homelab', repo: 'o/r', error: null, checkedAt: null }],
  modules: [mod('maj', { updateAvailable: true }), mod('occupe', { instances: 2 }), mod('nouveau', { installed: null, edition: 'pro' }), mod('futur', { installed: null, compatible: false, available: { version: '2.0.0', minCoreVersion: '9.0.0' } }), mod('base', { edition: 'core', required: true })],
};
const PLAN = { actions: [{ id: 'nouveau', action: 'install', name: { fr: 'Nom nouveau', en: '' }, from: null, to: '1.0.0', dependencies: ['pdfkit'], blocks: [] }], blocked: null, expect: { pro: 'a'.repeat(40) }, ok: true };
let CATALOG = CAT;
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Workspace /></QueryClientProvider>);
const card = async (id: string) => within(await screen.findByTestId(`module-${id}`));

beforeAll(async () => { const i = getI18n(); i.addResourceBundle('fr', 'mod:module-catalog', fr, true, true); i.addResourceBundle('en', 'mod:module-catalog', en, true, true); await i.changeLanguage('fr'); });
beforeEach(() => {
  ADMIN = true; CATALOG = CAT; apiFetch.mockReset();
  apiFetch.mockImplementation(async (u: string) => (u.endsWith('/catalog') ? CATALOG : u.includes('/history') ? [] : u.endsWith('/plan') ? PLAN : { historyId: 'h' }));
});

describe('module-catalog', () => {
  it('actions selon l\'état : retrait bloqué par les instances, cœur trop ancien, module requis', async () => {
    show();
    expect((await card('occupe')).getByRole('button', { name: 'Retirer' })).toBeDisabled();
    expect((await card('occupe')).getByText('Supprimez d\'abord ses instances')).toBeInTheDocument();
    expect((await card('futur')).getByRole('button', { name: 'Installer' })).toBeDisabled();
    expect((await card('base')).queryByRole('button')).toBeNull();
    expect((await card('maj')).getByText('Mise à jour : nouvelle révision de 1.0.0')).toBeInTheDocument();
  });
  it('panier → récapitulatif → appliquer (avec les SHA vus) → progression → rechargement proposé', async () => {
    show();
    fireEvent.click((await card('nouveau')).getByRole('button', { name: 'Installer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier le lot (1)' }));
    expect(await screen.findByText('Dépendances npm : pdfkit')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Appliquer et redémarrer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/module-catalog/apply', { method: 'POST', json: { install: ['nouveau'], update: [], remove: [], expect: PLAN.expect } }));
    expect(await screen.findByRole('progressbar')).toBeInTheDocument();
    act(() => onProgress!({ step: 'failed', percent: 30, status: 'failed', message: 'BUILD_FAILED' }));
    expect(screen.getByRole('alert')).toHaveTextContent('La compilation a échoué. Rien n\'a été changé.');
    act(() => onProgress!({ step: 'completed', percent: 100, status: 'completed', message: '' }));
    expect(screen.getByRole('button', { name: 'Recharger' })).toBeInTheDocument();
  });
  it('nomme les instances qui bloquent : sur la fiche et dans le récapitulatif', async () => {
    CATALOG = { ...CAT, modules: [mod('occupe', { instances: 1, instanceNames: ['NAS salon'] }), mod('maj', { updateAvailable: true })] };
    const blocked = { actions: [{ id: 'maj', action: 'update', from: '1.0.0', to: '1.0.0', dependencies: [], blocks: ['CLUSTER_ACTIVE'], blockInstances: { CLUSTER_ACTIVE: ['Site A', 'Site B'] } }], blocked: null, expect: {}, ok: false };
    apiFetch.mockImplementation(async (u: string) => (u.endsWith('/catalog') ? CATALOG : u.includes('/history') ? [] : blocked));
    show();
    expect((await card('occupe')).getByText(/Instances concernées : NAS salon/)).toBeInTheDocument();
    fireEvent.click((await card('maj')).getByRole('button', { name: 'Mettre à jour' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier le lot (1)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Instances concernées : Site A, Site B');
  });
  it('filtre par édition et recherche', async () => {
    show(); await card('maj');
    fireEvent.click(screen.getByRole('tab', { name: 'Pro' }));
    expect(screen.queryByTestId('module-maj')).toBeNull(); expect(screen.getByTestId('module-nouveau')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('Aucun module ne correspond.')).toBeInTheDocument();
  });
  it('installation bloquée : raison affichée, actions verrouillées ; non-admin : rien', async () => {
    CATALOG = { ...CAT, blocked: 'LOCAL_CHANGES' }; const v = show();
    expect((await card('nouveau')).getByRole('button', { name: 'Installer' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('modifications');
    v.unmount(); ADMIN = false; apiFetch.mockClear(); show();
    expect(screen.getByText('Réservé aux administrateurs.')).toBeInTheDocument(); expect(apiFetch).not.toHaveBeenCalled();
  });
  it('locales FR/EN : mêmes clés, événements et outils traduits', () => {
    const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
    expect(keys(fr).sort()).toEqual(keys(en).sort());
    for (const e of manifest.events) expect(fr.events).toHaveProperty(e.split('.')[1]!);
  });
});
