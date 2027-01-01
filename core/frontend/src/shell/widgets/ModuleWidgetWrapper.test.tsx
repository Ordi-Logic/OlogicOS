import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Instance, WidgetEntry, WidgetProps } from '../../types';

const instances: Instance[] = ['a', 'b', 'c'].map((n) => ({
  id: n, moduleId: 'demo', name: `inst-${n}`, enabled: true, config: {}, status: n === 'b' ? 'down' : 'ok',
  lastSeenAt: null, tags: [], createdAt: '', updatedAt: '',
}));

vi.mock('../../sdk/data', () => ({
  useInstances: () => ({ data: instances, isSuccess: true }),
  useModules: () => ({ data: [{ id: 'demo', status: 'loaded', error: null, version: '1', manifest: { id: 'demo', name: 'Demo', ui: { widget: { supportsAggregate: true } } } }] }),
}));
vi.mock('../../sdk/socket', () => ({ useModuleEvents: () => undefined }));
vi.mock('../../registry', () => ({
  getModuleUi: () => ({
    manifest: { id: 'demo', name: 'Demo' },
    Workspace: () => null,
    Widget: ({ instanceId, mode, instanceIds, compact }: WidgetProps) => (
      <div data-testid="demo-widget">{mode}:{instanceId ?? instanceIds?.join('+')}{compact ? ':compact' : ''}</div>
    ),
  }),
}));

import { ModuleWidgetWrapper } from './ModuleWidgetWrapper';
import { useDesktop } from '../../store/desktop';
import { desk } from '../../store/testing';

const entry = (over: Partial<WidgetEntry> = {}): WidgetEntry => ({
  id: 'w1', moduleId: 'demo', mode: 'single', displayMode: 'auto', x: 0, y: 0, w: 4, h: 12, g: 2,
  carouselAutoPlay: false, carouselIntervalSec: 8, ...over,
});
const openSettings = () => fireEvent.click(screen.getByRole('button', { name: /Widget settings/ }));
const mount = (e: WidgetEntry) => { useDesktop.getState().hydrate([desk([e])]); return render(<ModuleWidgetWrapper entry={e} editing={false} />); };

describe('ModuleWidgetWrapper', () => {
  beforeEach(() => useDesktop.getState().reset());

  it('auto + grande hauteur : liste compacte, une ligne par instance', () => {
    mount(entry({ h: 16 }));
    expect(screen.getByTestId('widget-w1')).toHaveAttribute('data-display', 'stacked');
    expect(screen.getAllByTestId('demo-widget').map((n) => n.textContent)).toEqual(['single:a:compact', 'single:b:compact', 'single:c:compact']);
  });

  it('auto + widget compact : carrousel, navigation, pagination et alerte sur le point de l\'instance en panne', () => {
    mount(entry({ h: 8 }));
    expect(screen.getByTestId('widget-w1')).toHaveAttribute('data-display', 'carousel');
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('single:a');
    fireEvent.click(screen.getByRole('button', { name: 'Next instance' }));
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('single:b');
    expect(screen.getByTestId('widget-badge')).toHaveTextContent('inst-b');
    const dots = screen.getAllByRole('tab');
    expect(dots).toHaveLength(3);
    expect(dots[1]).toHaveAccessibleName(/inst-b — error/);
    fireEvent.click(dots[2]!);
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('single:c');
  });

  it('single : instance ciblée + sélecteur qui persiste le choix', () => {
    mount(entry({ displayMode: 'single', targetInstanceId: 'c' }));
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('single:c');
    expect(screen.queryByRole('combobox')).toBeNull(); // l'en-tête ne porte plus aucun réglage
    openSettings();
    fireEvent.change(screen.getByRole('combobox', { name: 'Instance' }), { target: { value: 'a' } });
    expect(useDesktop.getState().widgets[0]!.targetInstanceId).toBe('a');
  });

  it('includedInstanceIds filtre la liste ; le menu de mode écrit displayMode', () => {
    mount(entry({ h: 16, includedInstanceIds: ['a', 'c'] }));
    expect(screen.getAllByTestId('demo-widget')).toHaveLength(2);
    openSettings();
    fireEvent.change(screen.getByRole('combobox', { name: 'Display mode' }), { target: { value: 'carousel' } });
    expect(useDesktop.getState().widgets[0]!.displayMode).toBe('carousel');
  });

  it('aggregate : le module garde la main (instanceIds), pas de contrôles multi-instances', () => {
    mount(entry({ mode: 'aggregate', displayMode: undefined }));
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('aggregate:a+b+c');
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('choix des instances : décocher, « seule », puis toutes', () => {
    const e = entry({ h: 16 });
    const { rerender } = mount(e);
    const sync = () => rerender(<ModuleWidgetWrapper entry={useDesktop.getState().widgets[0]!} editing={false} />);
    openSettings();
    fireEvent.click(screen.getByRole('checkbox', { name: 'inst-b' }));
    expect(useDesktop.getState().widgets[0]!.includedInstanceIds).toEqual(['a', 'c']);
    sync();
    fireEvent.click(screen.getByRole('button', { name: 'Only — inst-c' }));
    expect(useDesktop.getState().widgets[0]!.includedInstanceIds).toEqual(['c']);
    sync();
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('single:c');
    openSettings();
    expect(screen.getByRole('checkbox', { name: 'inst-c' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(useDesktop.getState().widgets[0]!.includedInstanceIds).toBeUndefined();
  });

  it('aggregate : le choix des instances filtre les instanceIds transmis au module', () => {
    mount(entry({ mode: 'aggregate', displayMode: undefined, includedInstanceIds: ['a', 'c'] }));
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('aggregate:a+c');
  });

  describe('colonnes', () => {
    const withWidth = (width: number) => vi.stubGlobal('ResizeObserver', class {
      cb: (e: { contentRect: { width: number } }[]) => void;
      constructor(cb: (e: { contentRect: { width: number } }[]) => void) { this.cb = cb; }
      observe() { this.cb([{ contentRect: { width } }]); }
      unobserve() {}
      disconnect() {}
    });
    afterEach(() => vi.unstubAllGlobals());

    it('widget large : liste en plusieurs colonnes, choix persisté', () => {
      withWidth(900);
      mount(entry({ h: 16 }));
      expect(screen.getByTestId('widget-stacked')).toHaveStyle({ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' });
      openSettings();
      fireEvent.change(screen.getByRole('combobox', { name: 'Columns' }), { target: { value: '2' } });
      expect(useDesktop.getState().widgets[0]!.columns).toBe(2);
    });

    it('widget étroit : une colonne, pas de sélecteur', () => {
      withWidth(320);
      mount(entry({ h: 16, columns: 3 }));
      expect(screen.getByTestId('widget-stacked')).toHaveStyle({ gridTemplateColumns: 'repeat(1, minmax(0, 1fr))' });
      openSettings();
      expect(screen.queryByRole('combobox', { name: 'Columns' })).toBeNull();
    });
  });

  it('instance cible supprimée : message dédié', () => {
    mount(entry({ displayMode: 'single', targetInstanceId: 'zzz' }));
    expect(screen.getByText('Instance deleted')).toBeInTheDocument();
  });
});
