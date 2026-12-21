import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import i18n from '../../i18n';
import IdentityProvidersSection from './IdentityProvidersSection';
import * as session from '../../auth/session';

const LDAP = { id: 'p1', type: 'ldap', name: 'AD Siège', enabled: true, autoCreate: true, allowAdminMapping: false, defaultRole: 'viewer', defaultGroupIds: [], groupMappings: [], config: { url: 'ldaps://dc.example.com', bindDn: 'cn=svc', baseDn: 'dc=ex', userFilter: '(uid={username})' }, secrets: { bindPassword: '********' } };
let calls: Array<{ url: string; init?: { method?: string; json?: unknown } }>;
function mock({ providers = [LDAP], features = ['external-auth'] as string[] } = {}) {
  calls = [];
  vi.spyOn(session, 'apiFetch').mockImplementation((async (url: string, init?: { method?: string; json?: unknown }) => {
    calls.push({ url, init });
    if (url === '/api/system/license') return { features };
    if (url === '/api/system/groups') return [{ id: 'g1', name: 'Ops' }];
    if (url.endsWith('/test')) return { ok: true, userFound: true };
    if (init?.method === 'POST' || init?.method === 'PATCH') return { ...LDAP, ...(init.json as object) };
    return providers;
  }) as typeof session.apiFetch);
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><IdentityProvidersSection /></QueryClientProvider>);
}

describe('Fournisseurs d\'identité (admin)', () => {
  beforeEach(async () => { vi.restoreAllMocks(); await i18n.changeLanguage('fr'); });
  afterEach(cleanup);

  it('liste les fournisseurs sans jamais afficher de secret', async () => {
    mock();
    expect(await screen.findByText('AD Siège')).toBeTruthy();
    expect(screen.getByText('ldaps://dc.example.com')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/svcpw/);
  });

  it('hors licence : bandeau et boutons d\'ajout désactivés', async () => {
    mock({ features: [] });
    expect(await screen.findByTestId('identity-unlicensed')).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('button', { name: /Ajouter LDAP/ }) as HTMLButtonElement).disabled).toBe(true));
  });

  it('création LDAP : modèle AD pré-remplit le filtre, secret envoyé, mappage de groupes', async () => {
    mock({ providers: [] });
    expect(await screen.findByTestId('identity-empty')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Ajouter LDAP/ }));
    const form = await screen.findByRole('dialog').catch(() => document.body);
    const q = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;
    fireEvent.change(q(/Nom affiché/), { target: { value: 'AD' } });
    fireEvent.change(q(/URL du serveur/), { target: { value: 'ldaps://dc.example.com' } });
    fireEvent.change(q(/DN du compte de service/), { target: { value: 'cn=svc,dc=ex' } });
    fireEvent.change(q(/Mot de passe du compte de service/), { target: { value: 'svcpw' } });
    fireEvent.change(q(/DN de base de recherche/), { target: { value: 'dc=ex' } });
    fireEvent.click(screen.getByRole('button', { name: /Ajouter une correspondance/ }));
    fireEvent.change(screen.getByLabelText('Groupe externe'), { target: { value: 'Admins' } });
    void form;
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.init?.method === 'POST')!;
    const body = post.init!.json as Record<string, unknown>;
    expect(post.url).toBe('/api/system/identity-providers');
    expect(body).toMatchObject({ type: 'ldap', name: 'AD', secret: 'svcpw', groupMappings: [{ match: 'Admins', role: 'viewer' }] });
    expect((body.config as Record<string, unknown>).userFilter).toContain('sAMAccountName');
  });

  it('édition : le secret n\'est pas renvoyé s\'il est laissé vide ; test de connexion', async () => {
    mock();
    fireEvent.click(await screen.findByRole('button', { name: 'Modifier' }));
    fireEvent.click(await screen.findByRole('button', { name: /Tester la connexion/ }));
    expect(await screen.findByText(/Connexion réussie/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.init?.method === 'PATCH')!.init!.json).not.toHaveProperty('secret');
  });
});
