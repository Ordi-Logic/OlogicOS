import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import { useAuth } from '../../auth/session';
import { IncidentBanner } from './tabs/IncidentBanner';
import { BottomTabBar } from './BottomTabBar';
import { useWindows } from '../../store/windows';

vi.mock('../../registry', () => ({ getModuleUi: () => ({ Workspace: () => null }) }));

const calls: { url: string; method: string }[] = [];
const modules = [{ id: 'inc', status: 'loaded', version: '1', error: null, manifest: { id: 'inc', name: 'Inc', ui: { pocket: { incidents: { list: '/incidents?status=open', ack: '/incidents/:id/ack' } } } } }];
const incidents = [{ id: 'a1', title: { fr: 'Disque plein', en: 'Disk full' }, severity: 'critical', status: 'open', contextLine: { instanceName: 'NAS', keyMetric: null } }, { id: 'a2', title: 'Latence', severity: 'warning', status: 'open' }];

beforeEach(() => {
  calls.length = 0;
  useAuth.setState({ status: 'authed', user: { id: 'u', email: 'a@b.c', role: 'operator', locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [] } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    const body = url === '/api/modules' ? modules : url.includes('/incidents?') ? incidents : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
});

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('Pocket', () => {
  it('affiche les incidents triés par gravité et acquitte en un clic', async () => {
    wrap(<IncidentBanner />);
    const rows = await screen.findAllByTestId('pocket-incident');
    expect(rows[0]).toHaveTextContent(/Disque plein|Disk full/);
    await userEvent.click(screen.getAllByRole('button', { name: /Acquitter|Acknowledge/ })[0]!);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/modules/inc/incidents/a1/ack')).toBe(true));
  });

  it('ouvre le détail du module au toucher', async () => {
    wrap(<IncidentBanner />);
    await userEvent.click((await screen.findAllByTestId('pocket-incident-open'))[0]!);
    expect(useWindows.getState().windows).toEqual([expect.objectContaining({ appId: 'workspace', moduleId: 'inc' })]);
  });

  it('masque l\'acquittement pour un viewer', async () => {
    useAuth.setState({ user: { ...useAuth.getState().user!, role: 'viewer' } });
    wrap(<IncidentBanner />);
    await screen.findAllByTestId('pocket-incident');
    expect(screen.queryByRole('button', { name: /Acquitter|Acknowledge/ })).toBeNull();
  });

  it('barre d\'onglets : 4 onglets, sélection et pastille', async () => {
    const onChange = vi.fn();
    render(<BottomTabBar tab="urgence" onChange={onChange} badge={3} />);
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    expect(screen.getByTestId('pocket-tab-urgence')).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByTestId('pocket-tab-modules'));
    expect(onChange).toHaveBeenCalledWith('modules');
  });
});
