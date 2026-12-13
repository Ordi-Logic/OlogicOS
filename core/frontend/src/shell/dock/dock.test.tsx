import { describe, expect, it, beforeEach } from 'vitest';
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

  it('le lanceur s’ouvre et se ferme avec Échap', () => {
    wrap();
    fireEvent.click(screen.getByTestId('dock-launcher'));
    expect(screen.getByTestId('app-launcher')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('app-launcher')).toBeNull();
  });
});
