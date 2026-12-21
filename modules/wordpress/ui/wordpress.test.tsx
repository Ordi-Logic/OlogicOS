import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useWordpress';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok', latencyMs: 84,
  counts: { posts: 12, drafts: 3, pages: 4, pendingComments: 2, plugins: 5, activePlugins: 4 },
  site: { title: 'Mon blog', description: 'Un site', url: 'https://blog.example.com/' },
  me: { user: 'Ed', roles: ['administrator'], canPublish: true, canManage: true }, unavailable: [], ...over,
});
const apiFetch = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'Blog', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:wordpress', fr, true, true);
  i18n.addResourceBundle('en', 'mod:wordpress', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
    if (url.endsWith('/latest')) return { snapshot: snap() };
    if (url.includes('/posts') && !opts?.method) return { items: [{ id: 1, title: 'Bonjour', status: 'publish', date: '2026-01-01T00:00:00', link: '', excerpt: '' }], total: 1, totalPages: 1 };
    if (url.includes('/comments') && !opts?.method) return { items: [{ id: 9, post: 1, author: 'Zoé', date: null, status: 'hold', excerpt: 'Super' }], total: 1, totalPages: 1 };
    if (url.endsWith('/plugins') && !opts?.method) return { items: [{ plugin: 'akismet/akismet', name: 'Akismet', version: '5.3', status: 'active', author: 'A' }, { plugin: 'hello/hello', name: 'Hello', version: '1.7', status: 'inactive', author: 'M' }], total: 2, active: 1 };
    if (url.endsWith('/test')) return { ok: true, user: 'Ed', roles: ['administrator'], latencyMs: 55 };
    return {};
  });
});

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|css)$/.test(f) && !/\.test\./.test(f) ? [p] : []; });
const keys = (o: unknown, p = ''): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => keys(v, p ? `${p}.${k}` : k)) : [p]);

describe('locales', () => {
  it('FR et EN ont exactement les mêmes clés', () => { expect(keys(fr).sort()).toEqual(keys(en).sort()); });
  it('aucune couleur hexadécimale en dur', () => {
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('toutes les clés statiques utilisées par t(...) existent', () => {
    const has = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined;
    const missing: string[] = [];
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1]) && !has(fr, `${m[1]}_other`)) missing.push(`${file}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
});

describe('Widget', () => {
  it('instance unique : compteurs et latence', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('wp-widget-posts')).toHaveTextContent('12');
    expect(screen.getByText(/2 commentaire/)).toBeInTheDocument();
  });
});

describe('Workspace', () => {
  it('3 onglets : vue d\'ensemble, contenu & modération, extensions', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('wp-tile-posts')).toHaveTextContent('12');
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: /tester la connexion/i }));
    await waitFor(() => expect(screen.getByTestId('wp-test-result')).toHaveTextContent('Ed'));
    fireEvent.click(screen.getByRole('tab', { name: /contenu/i }));
    expect(await screen.findByText('Bonjour')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /approuver/i }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/comments/9'), expect.objectContaining({ method: 'PUT', json: { status: 'approve' } })));
  });
  it('brouillon rapide : status draft forcé', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: /contenu/i }));
    fireEvent.change(await screen.findByLabelText('Titre'), { target: { value: 'Idée' } });
    fireEvent.click(screen.getByRole('button', { name: /créer le brouillon/i }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringMatching(/\/posts$/), expect.objectContaining({ method: 'POST', json: expect.objectContaining({ status: 'draft', title: 'Idée' }) })));
  });
  it('extensions : l\'interrupteur active une extension inactive', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: /extensions/i }));
    fireEvent.click(await screen.findByRole('switch', { name: /Hello/ }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/plugins/hello/hello'), expect.objectContaining({ method: 'PUT', json: { status: 'active' } })));
  });
});
