import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from '../i18n';
import { PlacementPicker, placementModes } from './PlacementPicker';
import type { Instance, Manifest } from '../types';

const manifest = (o: Partial<Manifest> = {}) => ({ id: 'web-server', version: '1', name: 'w', instanceConfig: { schema: [] }, satellite: { placement: { modes: ['failover', 'replicated'] } }, ...o }) as Manifest;
const inst = (o: Partial<Instance> = {}) => ({ id: 'i1', moduleId: 'web-server', name: 'site', enabled: true, config: {}, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '', satelliteId: null, ...o }) as Instance;
beforeEach(async () => {
  await i18n.changeLanguage('fr');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ available: true, items: [{ id: 's1', name: 'Site Nord', status: 'online' }, { id: 's2', name: 'Site Sud', status: 'offline' }] }), { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());
const wrap = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('PlacementPicker', () => {
  it('modes proposés seulement si le module les déclare', () => {
    expect(placementModes(manifest())).toEqual(['single', 'failover', 'replicated']);
    expect(placementModes(manifest({ satellite: {} }))).toEqual([]);
  });

  const expand = async () => fireEvent.click(await screen.findByRole('button', { name: /Placement \(cluster\)/ })); // section repliée par défaut

  it('section repliée par défaut', async () => {
    wrap(<PlacementPicker manifest={manifest()} instance={inst()} onApply={() => {}} />);
    const toggle = await screen.findByRole('button', { name: /Placement \(cluster\)/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByLabelText('Mode')).toBeNull();
  });

  it('réplication : au moins deux nœuds, le bouton envoie le placement choisi', async () => {
    const onApply = vi.fn();
    wrap(<PlacementPicker manifest={manifest()} instance={inst()} onApply={onApply} />);
    await expand();
    fireEvent.change(await screen.findByLabelText('Mode'), { target: { value: 'replicated' } });
    const apply = screen.getByRole('button', { name: 'Appliquer le placement' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Site Nord'));
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith({ mode: 'replicated', nodes: [null, 's1'], failback: false, graceSeconds: 30 });
  });

  it('basculement : l\'ordre des nœuds est modifiable ; nœud actif signalé', async () => {
    const onApply = vi.fn();
    wrap(<PlacementPicker manifest={manifest()} instance={inst({ satelliteId: 's1', placement: { mode: 'failover', nodes: ['s1', null], failback: false, graceSeconds: 30 } })} onApply={onApply} />);
    await expand();
    expect(await screen.findByText('actif')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Descendre Site Nord'));
    fireEvent.click(screen.getByLabelText('Revenir au nœud prioritaire une fois rétabli'));
    fireEvent.click(screen.getByRole('button', { name: 'Appliquer le placement' }));
    expect(onApply).toHaveBeenCalledWith({ mode: 'failover', nodes: [null, 's1'], failback: true, graceSeconds: 30 });
  });

  it('les nœuds s\'affichent dans leur ordre de priorité, et se réordonnent à l\'écran', async () => {
    wrap(<PlacementPicker manifest={manifest()} instance={inst({ satelliteId: 's1', placement: { mode: 'failover', nodes: ['s1', null], failback: false, graceSeconds: 30 } })} onApply={() => {}} />);
    await expand();
    await screen.findByText('actif');
    const order = () => screen.getAllByRole('checkbox').slice(0, 3).map((c) => c.getAttribute('aria-label'));
    expect(order()).toEqual(['Site Nord', 'Console maître', 'Site Sud']);
    fireEvent.click(screen.getByLabelText('Descendre Site Nord'));
    expect(order()).toEqual(['Console maître', 'Site Nord', 'Site Sud']);
  });

  it('masqué pour un module sans mode de placement', async () => {
    const { container } = wrap(<PlacementPicker manifest={manifest({ satellite: {} })} instance={inst()} onApply={() => {}} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe('');
  });
});
