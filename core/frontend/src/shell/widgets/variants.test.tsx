import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Instance, WidgetEntry, WidgetProps } from '../../types';

const instances: Instance[] = ['a', 'b'].map((n) => ({
  id: n, moduleId: 'demo', name: `inst-${n}`, enabled: true, config: {}, status: 'ok',
  lastSeenAt: null, tags: [], createdAt: '', updatedAt: '',
}));
const manifest = { id: 'demo', name: 'Demo', ui: { widget: { supportsAggregate: true, variants: [{ id: 'top', defaultSize: { w: 6, h: 4 } }, { id: 'fleet', supportsAggregate: true }] } } };

vi.mock('../../sdk/data', () => ({
  useInstances: () => ({ data: instances, isSuccess: true }),
  useModules: () => ({ data: [{ id: 'demo', status: 'loaded', error: null, version: '1', manifest }] }),
}));
vi.mock('../../sdk/socket', () => ({ useModuleEvents: () => undefined }));
vi.mock('../../registry', () => {
  const ui = { manifest: { id: 'demo', name: 'Demo' }, Widget: ({ mode, variant }: WidgetProps) => <div data-testid="demo-widget">{mode}:{variant ?? 'standard'}</div> };
  return { getModuleUi: () => ui, registry: new Map([['demo', ui]]) };
});

import { ModuleWidgetWrapper } from './ModuleWidgetWrapper';
import { AddWidgetDialog } from '../WidgetGrid';
import { useDesktop } from '../../store/desktop';
import { desk } from '../../store/testing';

const entry = (over: Partial<WidgetEntry> = {}): WidgetEntry => ({
  id: 'w1', moduleId: 'demo', mode: 'single', displayMode: 'single', targetInstanceId: 'a', x: 0, y: 0, w: 4, h: 12, g: 2, ...over,
});
const stored = () => useDesktop.getState().widgets[0]!;
const openSettings = () => fireEvent.click(screen.getByRole('button', { name: /Widget settings/ }));
const mount = (e: WidgetEntry) => { useDesktop.getState().hydrate([desk([e])]); return render(<ModuleWidgetWrapper entry={e} editing={false} />); };

describe('modèles de widget', () => {
  beforeEach(() => useDesktop.getState().reset());

  it('ajout : le modèle et sa taille sont enregistrés, la vue agrégée est masquée', () => {
    useDesktop.getState().hydrate([desk([])]);
    render(<AddWidgetDialog onClose={() => undefined} />);
    expect(screen.getByRole('option', { name: 'All instances' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'top' } });
    expect(screen.queryByRole('option', { name: 'All instances' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add to desktop' }));
    expect(stored()).toMatchObject({ variant: 'top', w: 6, h: 16, instanceId: 'a' });
    expect(stored()).not.toHaveProperty('size');
  });

  it('widget posé : transmet le modèle et permet d\'en changer sans bouger le widget', () => {
    const { rerender } = mount(entry({ variant: 'top' }));
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('single:top');
    openSettings();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: '' } });
    expect(stored().variant).toBeUndefined();
    expect(stored()).toMatchObject({ w: 4, h: 12 });
    rerender(<ModuleWidgetWrapper entry={stored()} editing={false} />);
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('single:standard');
  });

  it('widget agrégé : choisir un modèle le convertit en multi-instances', () => {
    mount(entry({ mode: 'aggregate', displayMode: undefined, targetInstanceId: undefined }));
    openSettings();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'top' } });
    expect(stored()).toMatchObject({ variant: 'top', mode: 'single', displayMode: 'auto' });
  });

  it('modèle agrégeable : ajouté et conservé en vue agrégée', () => {
    useDesktop.getState().hydrate([desk([])]);
    render(<AddWidgetDialog onClose={() => undefined} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'fleet' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Instance' }), { target: { value: '__all' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to desktop' }));
    expect(stored()).toMatchObject({ mode: 'aggregate', variant: 'fleet' });
  });

  it('widget agrégé : un modèle agrégeable reste agrégé', () => {
    const aggregate = entry({ mode: 'aggregate', displayMode: undefined, targetInstanceId: undefined });
    const { rerender } = mount(aggregate);
    openSettings();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'fleet' } });
    expect(stored()).toMatchObject({ mode: 'aggregate', variant: 'fleet' });
    rerender(<ModuleWidgetWrapper entry={stored()} editing={false} />);
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('aggregate:fleet');
  });

  it('modèle inconnu : rendu standard', () => {
    mount(entry({ variant: 'retire' }));
    expect(screen.getByTestId('demo-widget')).toHaveTextContent('single:standard');
  });
});
