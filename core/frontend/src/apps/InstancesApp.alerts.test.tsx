import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLanguage } from '../i18n';
import InstancesApp from './InstancesApp';
import type { Instance, ModuleInfo } from '../types';

const apiFetch = vi.fn();
vi.mock('../auth/session', async (orig) => ({
  ...(await orig<object>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useAuth: (sel: (s: { user: { role: string } }) => unknown) => sel({ user: { role: 'admin' } }),
}));
vi.mock('../registry', () => ({ getModuleUi: () => undefined }));

const withAlerts: ModuleInfo = {
  id: 'alpha', status: 'loaded', error: null, version: '1.0.0',
  manifest: { id: 'alpha', version: '1.0.0', name: 'Alpha', instanceConfig: { schema: [{ key: 'host', type: 'string' }] },
    alertDefinitions: [{ eventKey: 'alpha.down', label: { fr: 'Hôte hors ligne', en: 'Host offline' }, description: { fr: 'Injoignable', en: 'Unreachable' } }] },
};
const without: ModuleInfo = { id: 'beta', status: 'loaded', error: null, version: '1.0.0', manifest: { id: 'beta', version: '1.0.0', name: 'Beta', instanceConfig: { schema: [{ key: 'host', type: 'string' }] } } };
const inst = (moduleId: string): Instance => ({ id: 'i1', moduleId, name: 'srv', enabled: true, config: { host: 'h' }, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '' });
let modules: ModuleInfo[]; let instances: Instance[];

beforeAll(() => setLanguage('fr'));
beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (p: string) => {
    if (p === '/api/modules') return modules;
    if (p.startsWith('/api/instances?') || p === '/api/instances') return instances;
    if (p.endsWith('/alert-policies')) return { instanceId: 'i1', moduleId: 'alpha', intervalSec: 30, definitions: withAlerts.manifest!.alertDefinitions, alertPolicies: {} };
    return [];
  });
});
const renderApp = (moduleId: string) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><InstancesApp initialModuleId={moduleId} /></QueryClientProvider>);

describe('InstancesApp — onglet « Règles d\'alertes »', () => {
  it('module avec alertDefinitions : onglets Configuration / Règles, panneau chargé à la demande', async () => {
    modules = [withAlerts, without]; instances = [inst('alpha')];
    renderApp('alpha');
    await userEvent.click(await screen.findByRole('button', { name: /Modifier srv/ }));
    const tabs = await screen.findByRole('tablist');
    expect(within(tabs).getByRole('tab', { name: 'Configuration' })).toHaveAttribute('aria-selected', 'true');
    expect(apiFetch).not.toHaveBeenCalledWith('/api/instances/i1/alert-policies');
    await userEvent.click(within(tabs).getByRole('tab', { name: "Règles d'alertes & seuils" }));
    expect(await screen.findByText('Hôte hors ligne')).toBeInTheDocument();
    expect(screen.getByTestId('alert-policies')).toBeVisible();
    // Les réglages de l'instance (visibilité…) restent propres à l'onglet Configuration.
    expect(within(screen.getByRole('dialog')).getByText('Visibilité')).not.toBeVisible();
    await userEvent.click(within(tabs).getByRole('tab', { name: 'Configuration' }));
    expect(within(screen.getByRole('dialog')).getByText('Visibilité')).toBeVisible();
  });

  it('module sans alertDefinitions : aucun onglet', async () => {
    modules = [without]; instances = [inst('beta')];
    renderApp('beta');
    await userEvent.click(await screen.findByRole('button', { name: /Modifier srv/ }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('création : onglet des règles présent mais invite à enregistrer d\'abord', async () => {
    modules = [withAlerts]; instances = [];
    renderApp('alpha');
    await userEvent.click(await screen.findByRole('button', { name: /Nouvelle instance/ }));
    await userEvent.click(await screen.findByRole('tab', { name: "Règles d'alertes & seuils" }));
    expect(screen.getByText(/Enregistrez d'abord l'instance/)).toBeInTheDocument();
  });
});
