import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import i18n from '../../i18n';
import UsersApp from './UsersApp';
import { useAuth } from '../../auth/session';

const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><UsersApp /></QueryClientProvider>);
const admin = () => useAuth.setState({ user: { id: 'me', email: 'a@x.io', role: 'admin', locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [] }, status: 'authed' });

const USERS = [
  { id: 'u1', email: 'alice@x.io', username: null, displayName: 'Alice', role: 'operator', locale: 'fr', isActive: false, allowedModules: ['ping-monitor'], lastLoginAt: null, groupIds: ['g1'] },
  { id: 'u2', email: 'ftp@x.io', username: 'ftp', displayName: 'Robot FTP', role: 'viewer', locale: 'fr', isActive: true, allowedModules: [], lastLoginAt: null, groupIds: [], serviceOnly: true },
];
const GROUPS = [{ id: 'g1', name: 'Famille', description: '', allowedModules: [], memberIds: ['u1'] }];

function stub(calls: { url: string; method: string; body?: unknown }[]) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const u = String(url);
    if (method === 'GET' && u === '/api/system/users') return new Response(JSON.stringify(USERS), { status: 200 });
    if (method === 'GET' && u === '/api/system/groups') return new Response(JSON.stringify(GROUPS), { status: 200 });
    if (method === 'GET') return new Response('[]', { status: 200 });
    return new Response(JSON.stringify(method === 'POST' ? { ...GROUPS[0], id: 'g2' } : {}), { status: method === 'POST' ? 201 : 200 });
  }));
}

describe('Application Utilisateurs', () => {
  beforeEach(async () => { vi.restoreAllMocks(); await i18n.changeLanguage('fr'); admin(); });

  it('onglet Utilisateurs : rôle, état, groupes et badge « Service »', async () => {
    const calls: { url: string; method: string }[] = [];
    stub(calls);
    wrap();
    await waitFor(() => expect(screen.getByText('Alice')).toBeInTheDocument());
    expect(calls.map((c) => c.url)).toContain('/api/system/users');
    expect(screen.getByText('Opérateur')).toBeInTheDocument();
    expect(screen.getByText('Suspendu')).toBeInTheDocument();
    expect(screen.getByText('Famille')).toBeInTheDocument();
    expect(screen.getByTestId('badge-service')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('création d\'un compte de service : rôle et modules masqués, serviceOnly envoyé', async () => {
    const calls: { url: string; method: string; body?: any }[] = [];
    stub(calls);
    wrap();
    await waitFor(() => expect(screen.getByText('Alice')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Nouvel utilisateur/ }));
    const form = await screen.findByTestId('user-service-only');
    expect(screen.getByTestId('user-groups')).toBeInTheDocument();
    fireEvent.click(form.querySelector('input')!);
    expect(screen.queryByText('Modules autorisés')).toBeNull();
    const inputs = document.querySelectorAll('input[type="email"], input[type="password"]');
    fireEvent.change(inputs[0], { target: { value: 'svc@x.io' } });
    fireEvent.change(inputs[1], { target: { value: 'longenough' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/system/users')).toBe(true));
    const post = calls.find((c) => c.method === 'POST' && c.url === '/api/system/users')!;
    expect(post.body).toMatchObject({ email: 'svc@x.io', serviceOnly: true, role: 'viewer', groupIds: [] });
    expect(post.body.allowedModules).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('onglet Groupes : liste, création avec membres', async () => {
    const calls: { url: string; method: string; body?: any }[] = [];
    stub(calls);
    wrap();
    fireEvent.click(screen.getByRole('tab', { name: 'Groupes' }));
    await waitFor(() => expect(screen.getByText('Famille')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Nouveau groupe/ }));
    const name = await screen.findByLabelText('Nom du groupe');
    fireEvent.change(name, { target: { value: 'Invités' } });
    const members = await screen.findByTestId('group-members');
    await waitFor(() => expect(members.querySelectorAll('input').length).toBe(2));
    fireEvent.click(members.querySelectorAll('input')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url === '/api/system/groups/g2/members')).toBe(true));
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/system/groups')!.body).toMatchObject({ name: 'Invités' });
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ add: ['u2'], remove: [] });
    vi.unstubAllGlobals();
  });
});
