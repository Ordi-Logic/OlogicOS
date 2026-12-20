import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import '../../i18n';
import SystemSettingsApp from '../SystemSettingsApp';
import { useAuth } from '../../auth/session';
import { errText } from './shared';
import { ApiError } from '../../auth/session';
import i18n from '../../i18n';
import type { Role } from '../../types';

const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SystemSettingsApp /></QueryClientProvider>);
const as = (role: Role) => useAuth.setState({ user: { id: 'u1', email: 'a@x.io', role, locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [] }, status: 'authed' });

describe('Paramètres système', () => {
  beforeEach(async () => { vi.restoreAllMocks(); await i18n.changeLanguage('fr'); });

  it('admin : 10 sections ; operator et viewer : rien (le profil est dans « Mon profil »)', () => {
    as('admin');
    const { unmount } = wrap();
    expect(screen.getByRole('navigation').querySelectorAll('button')).toHaveLength(10);
    expect(screen.queryByRole('button', { name: /Mon profil/ })).toBeNull();
    unmount();
    for (const role of ['operator', 'viewer'] as const) {
      as(role);
      const r = wrap();
      expect(r.container.querySelectorAll('nav button')).toHaveLength(0);
      r.unmount();
    }
  });

  it('navigation : la section Utilisateurs interroge /api/system/users et affiche rôle et état', async () => {
    as('admin');
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify([{ id: 'u1', email: 'a@x.io', username: null, displayName: 'Alice', role: 'operator', locale: 'fr', isActive: false, allowedModules: ['ping-monitor'], lastLoginAt: null }]), { status: 200 });
    }));
    wrap();
    fireEvent.click(screen.getByRole('button', { name: /Utilisateurs/ }));
    await waitFor(() => expect(screen.getByText('Alice')).toBeInTheDocument());
    expect(calls).toContain('/api/system/users');
    expect(screen.getByText('Opérateur')).toBeInTheDocument();
    expect(screen.getByText('Suspendu')).toBeInTheDocument();
    expect(screen.getByText('ping-monitor')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('erreurs serveur traduites (FR/EN), jamais le code brut', async () => {
    const e = new ApiError(409, 'last_admin');
    await i18n.changeLanguage('fr');
    expect(errText(i18n.t, e)).toMatch(/dernier administrateur/);
    await i18n.changeLanguage('en');
    expect(errText(i18n.t, e)).toMatch(/last active administrator/);
    expect(errText(i18n.t, new ApiError(400, 'x', ['digit', 'min_length']))).toMatch(/digit/);
    await i18n.changeLanguage('fr');
  });

  it('aucune couleur hexadécimale en dur dans les composants', () => {
    const dir = join(__dirname);
    const files = [...readdirSync(dir).filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx')).map((f) => join(dir, f)), join(dir, '..', 'SystemSettingsApp.tsx')];
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
