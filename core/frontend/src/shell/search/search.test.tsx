import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useAuth } from '../../auth/session';
import '../../i18n';
import { useWindows } from '../../store/windows';
import { useDesktopShortcuts } from '../useDesktopShortcuts';
import { CommandPalette } from './CommandPalette';
import { useSearchPalette } from './store';

const mod = { id: 'demo', status: 'loaded', manifest: { id: 'demo', name: 'Démo', description: '', icon: 'box', category: 'tools' } };
const instance = { id: '1', moduleId: 'demo', name: 'Serveur Éole', enabled: true, status: 'ok' };

function setup(role: 'admin' | 'viewer' = 'admin') {
  useAuth.setState({ user: { id: 'u', username: 'u', role } as never, lock: null });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, refetchInterval: false } } });
  client.setQueryData(['modules'], [mod]);
  client.setQueryData(['instances', 'all'], [instance]);
  useSearchPalette.setState({ open: true });
  render(<QueryClientProvider client={client}><CommandPalette /></QueryClientProvider>);
  return screen.getByTestId('command-palette-input');
}
const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const options = () => screen.queryAllByRole('option').map((o) => o.textContent ?? '');

beforeEach(() => { useWindows.setState({ windows: [] }); useSearchPalette.setState({ open: false }); });

describe('CommandPalette', () => {
  it('retrouve une instance sans tenir compte des accents et l’ouvre avec Entrée', () => {
    const input = setup();
    type(input, 'eole');
    expect(options()).toHaveLength(1);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useSearchPalette.getState().open).toBe(false);
    expect(useWindows.getState().windows).toHaveLength(1);
    expect(useWindows.getState().windows[0]).toMatchObject({ moduleId: 'demo' });
  });

  it('n’offre ni applications ni actions d’administration au rôle viewer', () => {
    const input = setup('viewer');
    expect(options().join('|')).not.toMatch(/Utilisateurs|Users/);
    type(input, 'ajouter');
    expect(options()).toHaveLength(0);
  });

  it('se ferme avec Échap', () => {
    const input = setup();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });
});

describe('raccourci Ctrl+K', () => {
  const press = (target: Element) => act(() => { fireEvent.keyDown(target, { key: 'k', ctrlKey: true }); });

  it('ouvre la recherche, sauf dans un terminal ou un éditeur', () => {
    useAuth.setState({ lock: null });
    renderHook(() => useDesktopShortcuts());
    for (const cls of ['xterm', 'cm-editor']) {
      const zone = document.body.appendChild(document.createElement('div'));
      zone.className = cls;
      press(zone);
      expect(useSearchPalette.getState().open).toBe(false);
      zone.remove();
    }
    press(document.body);
    expect(useSearchPalette.getState().open).toBe(true);
  });

  it('cède la priorité à une application qui a déjà pris le raccourci', () => {
    useAuth.setState({ lock: null });
    renderHook(() => useDesktopShortcuts());
    const own = (e: Event) => e.preventDefault();
    document.addEventListener('keydown', own);
    press(document.body);
    document.removeEventListener('keydown', own);
    expect(useSearchPalette.getState().open).toBe(false);
  });
});
