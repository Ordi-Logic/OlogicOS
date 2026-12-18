import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../i18n';
import i18n from '../i18n';
import { RunOnPicker, isDelegable } from './RunOnPicker';
import type { Manifest } from '../types';

const manifest = (o: Partial<Manifest> = {}) => ({ id: 'ping-monitor', version: '1', name: 'p', instanceConfig: { schema: [] }, ...o }) as Manifest;
let payload: unknown;
beforeEach(async () => {
  await i18n.changeLanguage('fr');
  payload = { available: true, items: [{ id: 's1', name: 'Site Nord', status: 'online' }, { id: 's2', name: 'Site Sud', status: 'offline' }] };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());
const wrap = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('RunOnPicker', () => {
  it('modules délégables : sans permission, non singleton', () => {
    expect(isDelegable(manifest())).toBe(true);
    expect(isDelegable(manifest({ permissions: ['mcp:invoke', 'realtime:user', 'storage:access'] }))).toBe(true); // pontées
    expect(isDelegable(manifest({ permissions: ['integrations:use'] }))).toBe(false);
    expect(isDelegable(manifest({ singleton: true }))).toBe(false);
    expect(isDelegable(manifest({ satellite: { supported: false } }))).toBe(false);
  });

  it('propose le maître et les satellites, signale ceux hors ligne', async () => {
    const onChange = vi.fn();
    wrap(<RunOnPicker manifest={manifest()} value={null} onChange={onChange} />);
    const select = await screen.findByLabelText('Exécuter sur');
    expect(screen.getByRole('option', { name: 'Console maître' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Site Sud (hors ligne)' })).toBeTruthy();
    fireEvent.change(select, { target: { value: 's1' } });
    expect(onChange).toHaveBeenCalledWith('s1');
  });

  it('masqué si le module n\'est pas délégable', async () => {
    const { container } = wrap(<RunOnPicker manifest={manifest({ permissions: ['x'] })} value={null} onChange={() => {}} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe('');
  });

  it('masqué sans licence Enterprise ni satellite ; visible si l\'instance est déjà déléguée', async () => {
    payload = { available: false, items: [] };
    const { container } = wrap(<RunOnPicker manifest={manifest()} value={null} onChange={() => {}} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe('');
  });

  it('une instance déjà déléguée garde le sélecteur même sans licence active', async () => {
    payload = { available: false, items: [{ id: 's1', name: 'Site Nord', status: 'online' }] };
    wrap(<RunOnPicker manifest={manifest()} value="s1" onChange={() => {}} />);
    expect(await screen.findByLabelText('Exécuter sur')).toBeTruthy();
  });
});
