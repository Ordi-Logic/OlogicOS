import { describe, expect, it, beforeEach, vi } from 'vitest';
import { useAuth } from '../../auth/session';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import { Dock } from './Dock';
import { useWindows } from '../../store/windows';

const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}><Dock /></QueryClientProvider>);

describe('Dock', () => {
  beforeEach(() => useWindows.getState().reset());

  it('zone des fenêtres vide au démarrage, lanceurs et séparateur présents', () => {
    wrap();
    expect(screen.getByTestId('dock-launcher')).toBeInTheDocument();
    expect(screen.getByTestId('dock-modules')).toBeInTheDocument();
    expect(screen.getByTestId('dock-separator')).toBeInTheDocument();
    expect(screen.getByTestId('dock-taskbar').children).toHaveLength(0);
  });

  it('icône par module ouvert, réduction au clic, disparition à la fermeture', () => {
    const id = useWindows.getState().open({ appId: 'workspace', moduleId: 'demo' });
    wrap();
    const btn = screen.getByTestId('dock-ws-demo');
    expect(btn).toHaveAttribute('data-state', 'active');
    fireEvent.click(btn);
    expect(screen.getByTestId('dock-ws-demo')).toHaveAttribute('data-state', 'minimized');
    fireEvent.click(screen.getByTestId('dock-ws-demo'));
    expect(screen.getByTestId('dock-ws-demo')).toHaveAttribute('data-state', 'active');
    act(() => useWindows.getState().close(id));
    expect(screen.queryByTestId('dock-ws-demo')).toBeNull();
  });

  it('plusieurs fenêtres d’un module : badge numérique', () => {
    useWindows.getState().open({ appId: 'workspace', moduleId: 'demo' });
    useWindows.getState().open({ appId: 'settings', moduleId: 'demo' });
    wrap();
    expect(screen.getByTestId('dock-ws-demo-count')).toHaveTextContent('2');
  });

  it('le lanceur regroupe les applications par famille', () => {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    const mod = (id: string, category: string) => ({ id, status: 'loaded', manifest: { id, version: '1.0.0', name: id, category } });
    client.setQueryData(['modules'], [mod('pve', 'virtualization'), mod('nas', 'storage'), mod('pg', 'database'), mod('x', 'inconnue')]);
    render(<QueryClientProvider client={client}><Dock /></QueryClientProvider>);
    fireEvent.click(screen.getByTestId('dock-launcher'));
    const infra = screen.getByTestId('launcher-group-infrastructure');
    expect(infra).toContainElement(screen.getByTestId('launcher-card-pve'));
    expect(infra).toContainElement(screen.getByTestId('launcher-card-nas'));
    expect(screen.getByTestId('launcher-group-database')).toContainElement(screen.getByTestId('launcher-card-pg'));
    expect(screen.getByTestId('launcher-group-other')).toContainElement(screen.getByTestId('launcher-card-x'));
    expect(screen.queryByTestId('launcher-group-network')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /^(Bases de données|Databases)$/ }));
    expect(screen.queryByTestId('launcher-card-pve')).toBeNull();
  });

  it('favoris en tête du lanceur, enregistrés ; modules masqués absents', async () => {
    const user = { id: 'u', email: 'a@b.c', role: 'admin', locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [], launcherFavorites: ['module:pg'] } as const;
    useAuth.getState().setUser(user as never);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ...user, launcherFavorites: ['module:pg', 'module:pve'] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
      const mod = (id: string, category: string, hidden = false) => ({ id, status: 'loaded', hidden, manifest: { id, version: '1.0.0', name: id, category } });
      client.setQueryData(['modules'], [mod('pve', 'virtualization'), mod('pg', 'database'), mod('plex', 'media', true)]);
      render(<QueryClientProvider client={client}><Dock /></QueryClientProvider>);
      fireEvent.click(screen.getByTestId('dock-launcher'));
      expect(screen.queryByTestId('launcher-card-plex')).toBeNull();
      const favs = screen.getByTestId('launcher-group-__favorites');
      expect(favs).toContainElement(screen.getByTestId('launcher-card-pg'));
      expect(screen.queryByTestId('launcher-group-database')).toBeNull();
      await act(async () => { fireEvent.click(screen.getByTestId('launcher-favorite-pve')); });
      expect(screen.getByTestId('launcher-group-__favorites')).toContainElement(screen.getByTestId('launcher-card-pve'));
      expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', expect.objectContaining({ method: 'PATCH' }));
    } finally {
      vi.unstubAllGlobals();
      useAuth.getState().setUser(null as never);
    }
  });

  it('le lanceur s’ouvre et se ferme avec Échap', () => {
    wrap();
    fireEvent.click(screen.getByTestId('dock-launcher'));
    expect(screen.getByTestId('app-launcher')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('app-launcher')).toBeNull();
  });
});
