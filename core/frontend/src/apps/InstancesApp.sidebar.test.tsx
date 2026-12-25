import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLanguage } from '../i18n';
import InstancesApp from './InstancesApp';

vi.mock('../sdk/data', () => ({
  useModules: () => ({ data: [{ id: 'demo', status: 'loaded', manifest: { name: 'Demo', category: 'other', instanceConfig: {} } }], isLoading: false }),
  useInstances: () => ({ data: [] }),
}));

const renderApp = () => render(<QueryClientProvider client={new QueryClient()}><InstancesApp /></QueryClientProvider>);
const list = () => screen.queryByRole('navigation', { name: 'Modules' });
const toggle = () => screen.getByTestId('instances-sidebar-toggle');

beforeAll(() => setLanguage('fr'));
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('InstancesApp — barre latérale', () => {
  it('se replie et mémorise le choix en fenêtre large', async () => {
    const first = renderApp();
    await userEvent.click(toggle());
    expect(list()).toBeNull();
    first.unmount();
    renderApp();
    expect(list()).toBeNull();
    await userEvent.click(toggle());
    expect(list()).not.toBeNull();
  });

  it('en fenêtre étroite, laisse toute la place au contenu après le choix d\'un module', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(375);
    renderApp();
    expect(screen.queryByText('Sélectionnez un module.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Autre|other/i, expanded: false }));
    await userEvent.click(screen.getByRole('button', { name: /demo/i }));
    expect(list()).toBeNull();
    expect(screen.getByRole('heading', { name: /demo/i })).toBeTruthy();
    await userEvent.click(toggle());
    expect(list()).not.toBeNull();
  });
});
