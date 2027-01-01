import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import '../../i18n';
import i18n from '../../i18n';
import ProfileApp from './ProfileApp';
import { formatPreview } from './PreferencesSection';
import { useAuth } from '../../auth/session';
import type { User } from '../../types';

const base: User = { id: 'u1', email: 'ada@x.io', role: 'operator', locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [], displayName: 'ada', smbPasswordSet: false };
const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><ProfileApp /></QueryClientProvider>);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Mon profil', () => {
  beforeEach(async () => { await i18n.changeLanguage('fr'); useAuth.setState({ user: base, status: 'authed' }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sept sections accessibles à tout rôle, identité par défaut', async () => {
    wrap();
    expect(screen.getByRole('navigation').querySelectorAll('button')).toHaveLength(7);
    expect(await screen.findByLabelText('Prénom')).toBeInTheDocument();
  });

  it('identité : enregistre prénom/nom via PATCH /api/auth/profile et met à jour la session', async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return json({ user: { ...base, firstName: 'Ada', lastName: 'Lovelace', displayName: 'Ada Lovelace' } });
    }));
    wrap();
    fireEvent.change(await screen.findByLabelText('Prénom'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('Nom'), { target: { value: 'Lovelace' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(useAuth.getState().user?.firstName).toBe('Ada'));
    expect(calls[0].url).toBe('/api/auth/profile');
    expect(calls[0].body).toMatchObject({ firstName: 'Ada', lastName: 'Lovelace' });
  });

  it('coordonnées : changer le courriel exige le mot de passe actuel ; téléphone invalide refusé', async () => {
    wrap();
    fireEvent.click(screen.getByRole('button', { name: /Coordonnées/ }));
    const email = await screen.findByLabelText('Courriel');
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    fireEvent.change(email, { target: { value: 'ada@new.io' } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Mot de passe actuel/), { target: { value: 'pw' } });
    expect(save).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Cellulaire'), { target: { value: 'abc' } });
    expect(save).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Numéro invalide/);
  });

  it('mot de passe SMB : PUT /api/auth/smb-password, indicateur mis à jour, jamais de valeur relue', async () => {
    const calls: { url: string; method?: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
      return json({ user: { ...base, smbPasswordSet: true } });
    }));
    wrap();
    fireEvent.click(screen.getByRole('button', { name: /Identifiants/ }));
    expect(await screen.findByText('Aucun mot de passe SMB défini.')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('smb-new-password'), { target: { value: 'smb-secret-1' } });
    fireEvent.change(screen.getAllByLabelText(/Mot de passe OlogicOS actuel/)[0], { target: { value: 'current-pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Définir le mot de passe SMB' }));
    await waitFor(() => expect(screen.getByText('Un mot de passe SMB est défini.')).toBeInTheDocument());
    expect(calls.find((c) => c.method === 'PUT')).toMatchObject({ url: '/api/auth/smb-password', method: 'PUT', body: { currentPassword: 'current-pw', password: 'smb-secret-1' } });
    expect((screen.getByTestId('smb-new-password') as HTMLInputElement).value).toBe('');
  });

  it('mots de passe d’application : créé avec le mot de passe actuel, secret affiché une fois', async () => {
    const calls: { url: string; method?: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
      return json(init?.method === 'POST' ? { password: 'abcde-fghij' } : { available: true, items: [], user: base });
    }));
    wrap();
    fireEvent.click(screen.getByRole('button', { name: /Identifiants/ }));
    const block = await screen.findByTestId('app-passwords');
    fireEvent.change(screen.getByTestId('app-password-label'), { target: { value: 'Proxmox' } });
    fireEvent.change(block.querySelector('input[type="password"]')!, { target: { value: 'current-pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Créer un mot de passe d\'application' }));
    expect(await screen.findByTestId('app-password-secret')).toHaveValue('abcde-fghij');
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/auth/app-passwords', body: { label: 'Proxmox', currentPassword: 'current-pw' } });
  });

  it('aperçu régional : formats explicites', () => {
    expect(formatPreview('fr', 'UTC', 'ymd', '24h')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(formatPreview('fr', 'UTC', 'dmy', '12h')).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{1,2}:\d{2} (AM|PM)$/);
  });

  it('aucune couleur hexadécimale en dur dans les composants du profil', () => {
    for (const f of readdirSync(__dirname).filter((n) => /\.tsx?$/.test(n) && !n.includes('.test.') && n !== 'PreferencesSection.tsx')) expect(readFileSync(join(__dirname, f), 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
