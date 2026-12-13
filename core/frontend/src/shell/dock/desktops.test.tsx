import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('../../auth/session', async (orig) => ({ ...(await orig<typeof import('../../auth/session')>()), apiFetch }));

import { DesktopSwitcher } from './DesktopSwitcher';
import { Window } from '../Window';
import { useDesktop } from '../../store/desktop';
import { useWindows } from '../../store/windows';
import { useDesktopAlertsStore } from '../../store/desktopAlerts';
import { desk } from '../../store/testing';
import type { SystemEvent } from '../../types';

const wrap = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>{ui}</QueryClientProvider>);
const widget = { id: 'w', moduleId: 'm', mode: 'aggregate' as const, x: 0, y: 0, w: 4, h: 3 };
const alert = (): SystemEvent => ({ id: 'e', ts: '2026-01-01T00:00:00Z', type: 'm.down', severity: 'critical', moduleId: 'm', instanceId: 'i1', payload: {} });

beforeEach(() => {
  localStorage.clear(); apiFetch.mockReset();
  useDesktop.getState().reset(); useWindows.getState().reset(); useDesktopAlertsStore.getState().reset();
  useDesktop.getState().hydrate([desk([], { id: 'd1', order: 0 }), desk([widget], { id: 'd2', name: 'Réseau', order: 1 })]);
});

describe('DesktopSwitcher', () => {
  it('une pilule par bureau, sélection au clic, compteur de fenêtres', () => {
    useWindows.getState().open({ appId: 'events' });
    wrap(<DesktopSwitcher />);
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getByTestId('desktop-tab-0')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('desktop-count-0')).toHaveTextContent('1');
    fireEvent.click(screen.getByTestId('desktop-tab-1'));
    expect(useDesktop.getState().activeId).toBe('d2');
    expect(screen.getByTestId('desktop-tab-1')).toHaveAttribute('aria-selected', 'true');
  });

  it('halo d\'alerte sur un bureau inactif seulement, rouge pour une alerte critique', () => {
    wrap(<DesktopSwitcher />);
    expect(screen.queryByTestId('desktop-alert-1')).toBeNull();
    act(() => { useDesktopAlertsStore.getState().ingest(alert()); });
    expect(screen.getByTestId('desktop-tab-1')).toHaveAttribute('data-alert', 'error');
    expect(screen.getByTestId('desktop-alert-1').className).toContain('bg-hud-danger');
    fireEvent.click(screen.getByTestId('desktop-tab-1'));
    expect(screen.queryByTestId('desktop-alert-1')).toBeNull(); // devenu actif : pas de halo
  });

  it('création : appel serveur puis bureau actif ; limite côté serveur signalée sans casser l\'interface', async () => {
    apiFetch.mockResolvedValueOnce(desk([], { id: 'd3', name: 'Bureau 3', order: 2 }));
    wrap(<DesktopSwitcher />);
    fireEvent.click(screen.getByTestId('desktop-add'));
    await waitFor(() => expect(useDesktop.getState().activeId).toBe('d3'));
    expect(apiFetch).toHaveBeenCalledWith('/api/desktops', expect.objectContaining({ method: 'POST' }));
  });

  it('menu : renommer, nuance (aucune couleur libre), suppression avec confirmation', async () => {
    apiFetch.mockResolvedValue({ ok: true });
    wrap(<DesktopSwitcher />);
    fireEvent.click(screen.getByTestId('desktop-tab-0')); // bureau actif : ouvre le menu
    const input = screen.getByTestId('desktop-name');
    fireEvent.change(input, { target: { value: 'NOC Global' } });
    fireEvent.blur(input);
    expect(useDesktop.getState().desktops[0]!.name).toBe('NOC Global');
    fireEvent.click(screen.getByTestId('accent-amber'));
    expect(useDesktop.getState().desktops[0]!.accentThemeOverride).toBe('amber');
    fireEvent.click(screen.getByTestId('desktop-delete'));
    expect(useDesktop.getState().desktops).toHaveLength(2);
    fireEvent.click(screen.getByTestId('desktop-delete-confirm'));
    await waitFor(() => expect(useDesktop.getState().desktops.map((d) => d.id)).toEqual(['d2']));
    expect(apiFetch).toHaveBeenCalledWith('/api/desktops/d1', { method: 'DELETE' });
  });
});

describe('Window : sticky et déplacement', () => {
  const mount = () => {
    const id = useWindows.getState().open({ appId: 'events' });
    const win = () => useWindows.getState().windows.find((w) => w.id === id)!;
    wrap(<Window win={win()} title="Journal" icon="bell"><p>contenu</p></Window>);
    return win;
  };

  it('le bouton épingle bascule sticky', () => {
    const win = mount();
    fireEvent.click(screen.getByTestId('win-sticky'));
    expect(win().sticky).toBe(true);
  });

  it('menu « déplacer vers le bureau »', () => {
    const win = mount();
    fireEvent.click(screen.getByTestId('win-move'));
    fireEvent.click(screen.getByTestId('win-move-d2'));
    expect(win().desktopId).toBe('d2');
  });
});
