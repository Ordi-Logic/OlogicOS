import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_DESKTOPS, resolveTarget, useDesktop } from './desktop';
import { useWindows, isOnDesktop, topWindowId } from './windows';
import { alertLevels, useDesktopAlertsStore, widgetMatches } from './desktopAlerts';
import { desk } from './testing';
import type { SystemEvent, WidgetEntry } from '../types';

const w = (id: string, over: Partial<WidgetEntry> = {}): WidgetEntry => ({ id, moduleId: 'm', mode: 'single', displayMode: 'auto', x: 0, y: 0, w: 4, h: 3, ...over });
const three = () => [desk([w('a')], { id: 'd1', order: 0 }), desk([], { id: 'd2', name: 'Réseau', order: 1 }), desk([], { id: 'd3', name: 'ZFS', order: 2 })];

beforeEach(() => { localStorage.clear(); useDesktop.getState().reset(); useWindows.getState().reset(); useDesktopAlertsStore.getState().reset(); });

describe('bureaux virtuels : store', () => {
  it('hydrate : bureau actif = premier ; le bureau mémorisé sur l\'appareil est restauré s\'il existe', () => {
    useDesktop.getState().hydrate(three());
    expect(useDesktop.getState().activeId).toBe('d1');
    useDesktop.getState().switchTo({ id: 'd3' });
    useDesktop.getState().reset();
    useDesktop.getState().hydrate(three());
    expect(useDesktop.getState().activeId).toBe('d3');
    useDesktop.getState().reset();
    useDesktop.getState().hydrate(three().slice(0, 2)); // d3 n'existe plus
    expect(useDesktop.getState().activeId).toBe('d1');
  });

  it('chaque bureau a ses propres widgets', () => {
    useDesktop.getState().hydrate(three());
    useDesktop.getState().add({ moduleId: 'x', mode: 'aggregate' });
    expect(useDesktop.getState().widgets.map((x) => x.moduleId)).toEqual(['m', 'x']);
    useDesktop.getState().switchTo({ id: 'd2' });
    expect(useDesktop.getState().widgets).toEqual([]);
    useDesktop.getState().add({ moduleId: 'y', mode: 'aggregate' });
    useDesktop.getState().switchTo({ id: 'd1' });
    expect(useDesktop.getState().widgets.map((x) => x.moduleId)).toEqual(['m', 'x']);
    expect(useDesktop.getState().desktops[1]!.widgets.map((x) => x.moduleId)).toEqual(['y']);
  });

  it('switchTo : cyclique, par index, par id ; cibles invalides ignorées', () => {
    const ds = three();
    expect(resolveTarget(ds, 'd1', { delta: -1 })).toBe('d3');
    expect(resolveTarget(ds, 'd3', { delta: 1 })).toBe('d1');
    expect(resolveTarget(ds, 'd1', { index: 1 })).toBe('d2');
    expect(resolveTarget(ds, 'd1', { index: 7 })).toBeNull();
    expect(resolveTarget(ds, 'd1', { id: 'zzz' })).toBeNull();
    useDesktop.getState().hydrate(ds);
    useDesktop.getState().switchTo({ index: 9 });
    expect(useDesktop.getState().activeId).toBe('d1');
  });

  it('plafond de 8 bureaux ; suppression : le voisin reprend la main, ordres renumérotés, dernier bureau protégé', () => {
    useDesktop.getState().hydrate(three());
    for (let i = 4; i <= MAX_DESKTOPS; i++) expect(useDesktop.getState().addDesktop(desk([], { id: `d${i}`, order: i - 1 }), false)).toBe(true);
    expect(useDesktop.getState().addDesktop(desk([], { id: 'd9', order: 8 }))).toBe(false);
    useDesktop.getState().switchTo({ id: 'd2' });
    expect(useDesktop.getState().removeDesktop('d2')).toBe('d3');
    expect(useDesktop.getState().activeId).toBe('d3');
    expect(useDesktop.getState().desktops.map((d) => d.order)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    useDesktop.getState().reset();
    useDesktop.getState().hydrate([desk()]);
    expect(useDesktop.getState().removeDesktop('d1')).toBeNull();
  });

  it('reorder refuse une liste incomplète ou inconnue ; applyLayout garde la même référence si rien ne change', () => {
    useDesktop.getState().hydrate(three());
    useDesktop.getState().reorder(['d3', 'd2']);
    useDesktop.getState().reorder(['d3', 'd2', 'zzz']);
    expect(useDesktop.getState().desktops.map((d) => d.id)).toEqual(['d1', 'd2', 'd3']);
    useDesktop.getState().reorder(['d3', 'd1', 'd2']);
    expect(useDesktop.getState().desktops.map((d) => d.id)).toEqual(['d3', 'd1', 'd2']);
    const before = useDesktop.getState().desktops;
    expect(useDesktop.getState().applyLayout([])).toBe(false);
    expect(useDesktop.getState().desktops).toBe(before);
  });

  it('setRev ne modifie ni les widgets ni leur référence', () => {
    useDesktop.getState().hydrate(three());
    const ref = useDesktop.getState().desktops[0]!.widgets;
    useDesktop.getState().setRev('d1', 5);
    expect(useDesktop.getState().desktops[0]).toMatchObject({ rev: 5 });
    expect(useDesktop.getState().desktops[0]!.widgets).toBe(ref);
  });
});

describe('bureaux virtuels : fenêtres', () => {
  beforeEach(() => useDesktop.getState().hydrate(three()));

  it('une fenêtre s\'ouvre sur le bureau actif et n\'est visible que là', () => {
    const a = useWindows.getState().open({ appId: 'events' });
    useDesktop.getState().switchTo({ id: 'd2' });
    const b = useWindows.getState().open({ appId: 'instances' });
    const ws = useWindows.getState().windows;
    expect(ws.find((x) => x.id === a)!.desktopId).toBe('d1');
    expect(ws.find((x) => x.id === b)!.desktopId).toBe('d2');
    expect(isOnDesktop(ws[0]!, 'd2')).toBe(false);
    expect(topWindowId(ws, 'd2')).toBe(b);
    expect(topWindowId(ws, 'd1')).toBe(a);
  });

  it('rouvrir une fenêtre d\'un autre bureau la ramène sur le bureau courant', () => {
    const a = useWindows.getState().open({ appId: 'events' });
    useDesktop.getState().switchTo({ id: 'd3' });
    expect(useWindows.getState().open({ appId: 'events' })).toBe(a);
    expect(useWindows.getState().windows[0]!.desktopId).toBe('d3');
  });

  it('sticky : visible partout, non déplaçable ; rouvrir ne la déplace pas ; désépingler la garde ici', () => {
    const a = useWindows.getState().open({ appId: 'events' });
    useWindows.getState().toggleSticky(a);
    const sticky = () => useWindows.getState().windows[0]!;
    expect(['d1', 'd2', 'd3'].every((d) => isOnDesktop(sticky(), d))).toBe(true);
    useWindows.getState().moveToDesktop(a, 'd2');
    expect(sticky().desktopId).toBe('d1');
    useDesktop.getState().switchTo({ id: 'd2' });
    useWindows.getState().open({ appId: 'events' });
    expect(sticky().desktopId).toBe('d1');
    useWindows.getState().toggleSticky(a);
    expect(sticky()).toMatchObject({ sticky: false, desktopId: 'd2' });
  });

  it('moveToDesktop, reassignDesktop (suppression d\'un bureau), toggleShowDesktop limité au bureau courant', () => {
    const a = useWindows.getState().open({ appId: 'events' });
    useDesktop.getState().switchTo({ id: 'd2' });
    const b = useWindows.getState().open({ appId: 'instances' });
    useWindows.getState().toggleShowDesktop();
    const by = (id: string) => useWindows.getState().windows.find((x) => x.id === id)!;
    expect([by(a).minimized, by(b).minimized]).toEqual([false, true]);
    useWindows.getState().moveToDesktop(a, 'd3');
    expect(by(a).desktopId).toBe('d3');
    useWindows.getState().reassignDesktop('d3', 'd1');
    expect(by(a).desktopId).toBe('d1');
  });
});

describe('alertes par bureau', () => {
  const ev = (type: string, severity: SystemEvent['severity'], instanceId: string | null = 'i1', moduleId = 'm'): SystemEvent =>
    ({ id: type + severity, ts: '2026-01-01T00:00:00Z', type, severity, moduleId, instanceId, payload: {} });
  const levels = () => alertLevels(useDesktop.getState().desktops, Object.values(useDesktopAlertsStore.getState().alerts), []);

  it('widgetMatches : module, instance ciblée, instances incluses, agrégé, événement de module', () => {
    expect(widgetMatches(w('a'), 'm', 'i1')).toBe(true);
    expect(widgetMatches(w('a'), 'autre', 'i1')).toBe(false);
    expect(widgetMatches(w('a', { displayMode: 'single', targetInstanceId: 'i2' }), 'm', 'i1')).toBe(false);
    expect(widgetMatches(w('a', { displayMode: 'single', targetInstanceId: 'i1' }), 'm', 'i1')).toBe(true);
    expect(widgetMatches(w('a', { includedInstanceIds: ['i3'] }), 'm', 'i1')).toBe(false);
    expect(widgetMatches(w('a', { mode: 'aggregate' }), 'm', 'i9')).toBe(true);
    expect(widgetMatches(w('a', { displayMode: 'single', targetInstanceId: 'i2' }), 'm', null)).toBe(true);
  });

  it('une alerte colore uniquement les bureaux concernés ; critique > avertissement ; recovered la lève ; acquittement local', () => {
    useDesktop.getState().hydrate(three());
    const s = useDesktopAlertsStore.getState();
    s.ingest(ev('m.threshold', 'warning'));
    expect(levels().get('d1')).toBe('warning');
    expect(levels().has('d2')).toBe(false);
    s.ingest(ev('m.down', 'critical'));
    expect(levels().get('d1')).toBe('error');
    s.ack('m|i1');
    expect(levels().has('d1')).toBe(false);
    s.ingest(ev('m.down', 'error'));
    expect(levels().get('d1')).toBe('error');
    s.ingest(ev('m.recovered', 'info'));
    expect(levels().size).toBe(0);
  });

  it('l\'état des instances (down/degraded) compte aussi, sans alerte d\'événement', () => {
    useDesktop.getState().hydrate(three());
    const lv = alertLevels(useDesktop.getState().desktops, [], [{ id: 'i1', moduleId: 'm', status: 'degraded' }, { id: 'i2', moduleId: 'x', status: 'down' }]);
    expect(lv.get('d1')).toBe('warning');
    expect(lv.size).toBe(1);
  });

  it('ignore les événements info et sans module', () => {
    const s = useDesktopAlertsStore.getState();
    expect(s.ingest(ev('m.sample', 'info'))).toBeNull();
    expect(s.ingest({ ...ev('x', 'critical'), moduleId: null })).toBeNull();
    expect(Object.keys(useDesktopAlertsStore.getState().alerts)).toHaveLength(0);
  });
});
