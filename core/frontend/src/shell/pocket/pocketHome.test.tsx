import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import type { WidgetEntry } from '../../types';

vi.mock('../../sdk/data', () => ({ useModules: () => ({ data: [{ id: 'hid', hidden: true }] }), useInstances: () => ({ data: [] }) }));
vi.mock('./tabs/IncidentBanner', () => ({ IncidentBanner: () => null }));
vi.mock('./tabs/QuickActionGrid', () => ({ QuickActionGrid: () => null }));
vi.mock('../dock/DesktopSwitcher', () => ({ DesktopMenu: () => null, SharedDesktops: () => null }));
vi.mock('../WidgetGrid', () => ({ AddWidgetDialog: () => <div data-testid="add-dialog" /> }));
vi.mock('../widgets/ModuleWidgetWrapper', () => ({
  ModuleWidgetWrapper: ({ entry, editing }: { entry: WidgetEntry; editing: boolean }) => <div data-testid="widget">{entry.id}:{entry.h}{editing ? ':edit' : ''}</div>,
}));

import { PocketHome } from './tabs/PocketHome';
import { mobileSorted, useDesktop } from '../../store/desktop';
import { desk } from '../../store/testing';

const w = (id: string, over: Partial<WidgetEntry> = {}): WidgetEntry => ({ id, moduleId: 'demo', mode: 'single', displayMode: 'auto', x: 0, y: 0, w: 4, h: 12, g: 2, ...over });
const shown = () => screen.getAllByTestId('widget').map((n) => n.textContent);
const stored = (id: string) => useDesktop.getState().widgets.find((x) => x.id === id)!;

beforeEach(() => {
  localStorage.clear();
  useDesktop.getState().reset();
  useDesktop.getState().hydrate([
    desk([w('b', { x: 4 }), w('c', { y: 12 }), w('a'), w('z', { moduleId: 'hid' })]),
    desk([w('m')], { id: 'd2', name: 'Mobile', order: 1 }),
  ]);
});

describe('Pocket : widgets', () => {
  it('ordre de lecture de la grille par défaut, rang mobile prioritaire, widgets sans rang à la fin', () => {
    expect(mobileSorted([w('b', { x: 4 }), w('c', { y: 12 }), w('a')]).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(mobileSorted([w('a'), w('c', { y: 12, mobileOrder: 0 })]).map((x) => x.id)).toEqual(['c', 'a']);
  });

  it('choisit un autre bureau et le mémorise sur l\'appareil', () => {
    render(<PocketHome />);
    fireEvent.change(screen.getByRole('combobox', { name: /Virtual desktops/i }), { target: { value: 'd2' } });
    expect(shown()).toEqual(['m:12']);
    expect(localStorage.getItem('ologicos.desktop.active')).toBe('d2');
  });

  it('réordonne et règle la hauteur sans toucher à la disposition du bureau, puis retire le mode édition', () => {
    render(<PocketHome />);
    expect(shown()).toEqual(['a:12', 'b:12', 'c:12']);
    fireEvent.click(screen.getByRole('button', { name: 'Organize' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Move down' })[0]!);
    expect(shown()).toEqual(['b:12:edit', 'a:12:edit', 'c:12:edit']);
    fireEvent.change(screen.getAllByRole('combobox', { name: 'Mobile height' })[0]!, { target: { value: 'l' } });
    expect(shown()[0]).toBe('b:20:edit');
    expect(stored('b')).toMatchObject({ x: 4, y: 0, w: 4, h: 12, mobileOrder: 0, mobileHeight: 'l' });
    fireEvent.click(screen.getByRole('button', { name: 'Add a widget' }));
    expect(screen.getByTestId('add-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(shown()[0]).toBe('b:20');
  });
});
