import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../i18n';
import { useAuth } from '../auth/session';
import { useViewportPref } from '../hooks/useViewportMode';
import { TopBar } from './TopBar';

beforeEach(() => {
  localStorage.clear();
  useViewportPref.setState({ preference: 'desktop' });
  useAuth.setState({ status: 'authed', user: { id: 'u', email: 'a@b.c', role: 'admin', locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [] } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
});

describe('TopBar — mode d\'affichage', () => {
  it('permet de repasser en mode Pocket depuis le bureau', async () => {
    render(<QueryClientProvider client={new QueryClient()}><TopBar /></QueryClientProvider>);
    await userEvent.click(screen.getByRole('button', { name: /Thème|Theme/ }));
    await userEvent.click(screen.getByTestId('viewport-pocket'));
    expect(useViewportPref.getState().preference).toBe('pocket');
    expect(localStorage.getItem('ologicos.viewport')).toBe('pocket');
  });
});
