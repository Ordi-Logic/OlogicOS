import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLanguage } from '../i18n';
import { AlertPoliciesPanel, confirmDelaySec, minimize } from './AlertPoliciesPanel';
import type { AlertDefinition } from '../types';

const apiFetch = vi.fn();
vi.mock('../auth/session', async (orig) => ({ ...(await orig<object>()), apiFetch: (...a: unknown[]) => apiFetch(...a) }));

const defs: AlertDefinition[] = [
  { eventKey: 'm.disk-high', label: { fr: 'Disque presque plein', en: 'Disk almost full' }, description: { fr: 'Occupation élevée', en: 'High usage' }, defaultConsecutiveCount: 1, defaultThreshold: { value: 90, unit: '%', min: 50, max: 99 } },
  { eventKey: 'm.down', label: { fr: 'Hôte hors ligne', en: 'Host offline' }, description: { fr: 'Injoignable', en: 'Unreachable' } },
];
const view = (alertPolicies = {}) => ({ instanceId: 'i1', moduleId: 'm', intervalSec: 30, definitions: defs, alertPolicies });
const renderPanel = (canWrite = true) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AlertPoliciesPanel instanceId="i1" definitions={defs} canWrite={canWrite} /></QueryClientProvider>,
);

beforeAll(() => setLanguage('fr'));
beforeEach(() => { apiFetch.mockReset(); });

describe('helpers', () => {
  it('délai de confirmation = (N−1) × intervalle', () => {
    expect(confirmDelaySec(1, 30)).toBe(0);
    expect(confirmDelaySec(3, 30)).toBe(60);
  });
  it('minimize ne conserve que les écarts aux défauts', () => {
    expect(minimize(defs[0]!, { enabled: true, consecutiveCount: 1, cooldownMinutes: 0, severityOverride: 'default', thresholdOverride: 90 })).toEqual({});
    expect(minimize(defs[0]!, { enabled: false, consecutiveCount: 3, thresholdOverride: 92, severityOverride: 'warning', cooldownMinutes: 15 }))
      .toEqual({ enabled: false, consecutiveCount: 3, thresholdOverride: 92, severityOverride: 'warning', cooldownMinutes: 15 });
  });
});

describe('AlertPoliciesPanel', () => {
  it('affiche les alertes FR, le délai calculé et enregistre uniquement les écarts', async () => {
    apiFetch.mockImplementation(async (_p: string, init?: { method?: string }) => (init?.method === 'PUT' ? view({ 'm.disk-high': { consecutiveCount: 3 } }) : view()));
    renderPanel();
    expect(await screen.findByText('Disque presque plein')).toBeInTheDocument();
    const count = screen.getAllByLabelText(/Répétitions avant incident/)[0]!;
    await userEvent.clear(count); await userEvent.type(count, '3');
    expect(screen.getByText(/Confirmation après ≈ 1 min/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/instances/i1/alert-policies', { method: 'PUT', json: { alertPolicies: { 'm.disk-high': { consecutiveCount: 3 } } } }));
  });

  it('« Tout désactiver » puis réinitialiser', async () => {
    apiFetch.mockResolvedValue(view());
    renderPanel();
    await screen.findByText('Hôte hors ligne');
    await userEvent.click(screen.getByRole('button', { name: 'Tout désactiver' }));
    expect(screen.getAllByRole('switch').every((s) => !(s as HTMLInputElement).checked)).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Réinitialiser par défaut' }));
    expect(screen.getAllByRole('switch').every((s) => (s as HTMLInputElement).checked)).toBe(true);
  });

  it('lecture seule : aucun bouton d\'écriture, champs désactivés', async () => {
    apiFetch.mockResolvedValue(view());
    renderPanel(false);
    await screen.findByText('Disque presque plein');
    expect(screen.queryByRole('button', { name: 'Enregistrer les règles' })).toBeNull();
    expect(screen.getAllByRole('switch')[0]).toBeDisabled();
  });
});
