import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../../i18n';
import i18n from '../../i18n';
import IntegrationsSection from './IntegrationsSection';

const DRIVERS = [
  { driver: 'discord', category: 'notification', fields: [{ key: 'webhookUrl', type: 'secret', required: true }] },
  { driver: 'gridfs', category: 'storage', fields: [{ key: 'bucketName', type: 'string', required: true, default: 'fs' }, { key: 'mongoUri', type: 'secret' }] },
  { driver: 'google-drive', category: 'storage', fields: [{ key: 'serviceAccountJson', type: 'secret', required: true }, { key: 'folderId', type: 'string', required: true }] },
];
const mk = (o: Record<string, unknown>) => ({ category: 'storage', isDefault: false, enabled: true, lastTest: null, createdAt: '', updatedAt: '', config: {}, ...o });
let items: ReturnType<typeof mk>[];
const calls: { url: string; method: string; body?: unknown }[] = [];

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  calls.length = 0;
  items = [
    mk({ id: 'gdrive-rapports', name: 'Google Drive — Rapports Mensuels', driver: 'google-drive', isDefault: true, config: { serviceAccountJson: '********', folderId: 'F'.repeat(12) } }),
    mk({ id: 'gdrive-configs', name: 'Google Drive — Sauvegardes Configs', driver: 'google-drive', config: { serviceAccountJson: '********', folderId: 'G'.repeat(12) } }),
    mk({ id: 'discord-ops', name: 'Discord Ops', category: 'notification', driver: 'discord', isDefault: true, config: { webhookUrl: '********' }, lastTest: { at: '', ok: true, latencyMs: 42 } }),
  ];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url).endsWith('/drivers')) return new Response(JSON.stringify(DRIVERS), { status: 200 });
    if (String(url).endsWith('/test')) return new Response(JSON.stringify({ ok: true, latencyMs: 12 }), { status: 200 });
    if (method === 'POST' && String(url).endsWith('/duplicate')) return new Response(JSON.stringify(mk({ id: 'copie', name: 'copie', driver: 'google-drive', enabled: false, config: { serviceAccountJson: '********', folderId: 'F'.repeat(12) } })), { status: 201 });
    if (method === 'POST') return new Response(JSON.stringify(mk({ id: 'new', name: 'x', driver: 'gridfs' })), { status: 201 });
    return new Response(JSON.stringify(items), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());
const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><IntegrationsSection /></QueryClientProvider>);

describe('Connecteurs & Intégrations', () => {
  it('cartes par catégorie : nom, badge driver, badge « Par défaut », interrupteur, 4 actions ; plusieurs instances du même driver', async () => {
    wrap();
    const a = await screen.findByTestId('integration-gdrive-rapports');
    const b = screen.getByTestId('integration-gdrive-configs');
    expect(within(a).getByText('Google Drive — Rapports Mensuels')).toBeInTheDocument();
    expect(within(a).getByText('Par défaut')).toBeInTheDocument();
    expect(within(b).queryByText('Par défaut')).toBeNull();
    expect(within(a).getByRole('switch')).toBeChecked();
    for (const n of ['Tester', 'Dupliquer', 'Modifier']) expect(within(a).getByRole('button', { name: n })).toBeInTheDocument();
    expect(within(a).getByRole('button', { name: /Supprimer/ })).toBeInTheDocument();
    expect(within(screen.getByTestId('integration-discord-ops')).getByText(/42 ms/)).toBeInTheDocument();
    expect(screen.getByText('Notifications')).toBeInTheDocument(); expect(screen.getByText('Courriel')).toBeInTheDocument(); expect(screen.getByText('Stockage')).toBeInTheDocument();
  });

  it('Tester appelle /test ; l\'interrupteur PATCH enabled ; Dupliquer appelle /duplicate puis ouvre l\'édition', async () => {
    wrap();
    const a = await screen.findByTestId('integration-gdrive-configs');
    fireEvent.click(within(a).getByRole('button', { name: 'Tester' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/gdrive-configs/test') && c.method === 'POST')).toBe(true));
    fireEvent.click(within(a).getByRole('switch'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ enabled: false }));
    fireEvent.click(within(a).getByRole('button', { name: 'Dupliquer' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('copie');
  });

  it('formulaire dynamique selon le driver ; secret en champ masqué ; création sans secret en clair dans le DOM', async () => {
    wrap();
    await screen.findByTestId('integration-gdrive-rapports');
    fireEvent.click(screen.getAllByRole('button', { name: 'Ajouter une instance' })[2]); // Stockage
    const dlg = await screen.findByRole('dialog');
    const driver = within(dlg).getByLabelText('Type de connecteur') as HTMLSelectElement;
    fireEvent.change(driver, { target: { value: 'gridfs' } });
    expect(within(dlg).getByLabelText(/Nom du bucket GridFS/)).toHaveValue('fs');
    const uri = within(dlg).getByLabelText(/URI MongoDB secondaire/) as HTMLInputElement;
    expect(uri.type).toBe('password');
    fireEvent.change(within(dlg).getByLabelText('Nom de l\'instance'), { target: { value: 'GridFS — Archives' } });
    fireEvent.change(within(dlg).getByLabelText(/Nom du bucket GridFS/), { target: { value: 'ologicos_reports' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/integrations'))?.body).toEqual({ name: 'GridFS — Archives', driver: 'gridfs', config: { bucketName: 'ologicos_reports' }, isDefault: false }));
  });

  it('édition : secret masqué conservé (non renvoyé tant qu\'il n\'est pas remplacé)', async () => {
    wrap();
    const a = await screen.findByTestId('integration-gdrive-configs');
    fireEvent.click(within(a).getByRole('button', { name: 'Modifier' }));
    const dlg = await screen.findByRole('dialog');
    const json = within(dlg).getByLabelText(/JSON du compte de service/) as HTMLTextAreaElement;
    expect(json.value).toBe(''); expect(json.placeholder).toBe('********');
    fireEvent.change(within(dlg).getByLabelText(/Identifiant du dossier cible/), { target: { value: 'H'.repeat(12) } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      const p = calls.find((c) => c.method === 'PATCH')?.body as { config: Record<string, unknown> };
      expect(p.config).toEqual({ folderId: 'H'.repeat(12) });
    });
  });

  it('parité FR/EN des clés system.integrations', () => {
    const load = (l: string) => JSON.parse(readFileSync(join(__dirname, '..', '..', 'i18n', 'locales', `${l}.json`), 'utf8')).system.integrations;
    const keys = (o: Record<string, unknown>, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
    expect(keys(load('en')).sort()).toEqual(keys(load('fr')).sort());
  });
});
