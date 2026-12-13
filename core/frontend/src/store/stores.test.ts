import { beforeEach, describe, expect, it } from 'vitest';
import { useWindows, winKey, MIN_W, MIN_H } from './windows';
import { useDesktop, MAX_WIDGETS } from './desktop';
import { desk } from './testing';
import { useNotifications } from './notifications';
import type { SystemEvent } from '../types';

describe('gestionnaire de fenêtres', () => {
  beforeEach(() => useWindows.getState().reset());

  it('une seule fenêtre par (app, module) : rouvrir restaure et passe devant', () => {
    const { open, minimize } = useWindows.getState();
    const a = open({ appId: 'instances' });
    const b = open({ appId: 'workspace', moduleId: 'ping' });
    expect(a).not.toBe(b);
    minimize(a);
    const again = useWindows.getState().open({ appId: 'instances' });
    const { windows } = useWindows.getState();
    expect(again).toBe(a);
    expect(windows).toHaveLength(2);
    const wa = windows.find((w) => w.id === a)!;
    expect(wa.minimized).toBe(false);
    expect(wa.z).toBeGreaterThan(windows.find((w) => w.id === b)!.z);
  });

  it('même app pour deux modules différents = deux fenêtres', () => {
    const { open } = useWindows.getState();
    open({ appId: 'workspace', moduleId: 'a' });
    open({ appId: 'workspace', moduleId: 'b' });
    expect(useWindows.getState().windows).toHaveLength(2);
    expect(winKey({ appId: 'workspace', moduleId: 'a' })).not.toBe(winKey({ appId: 'workspace', moduleId: 'b' }));
  });

  it('cascade de positions, fermeture, focus', () => {
    const s = useWindows.getState();
    const ids = [s.open({ appId: 'a' }), s.open({ appId: 'b' }), s.open({ appId: 'c' })];
    const ws = useWindows.getState().windows;
    expect(new Set(ws.map((w) => `${w.x},${w.y}`)).size).toBe(3);
    useWindows.getState().focus(ids[0]!);
    const top = useWindows.getState().windows.find((w) => w.id === ids[0])!;
    expect(Math.max(...useWindows.getState().windows.map((w) => w.z))).toBe(top.z);
    useWindows.getState().close(ids[1]!);
    expect(useWindows.getState().windows.map((w) => w.appId)).toEqual(['a', 'c']);
  });

  it('focus d\'une fenêtre réduite la restaure ; maximiser bascule ; taille minimale imposée', () => {
    const s = useWindows.getState();
    const id = s.open({ appId: 'a' });
    useWindows.getState().minimize(id);
    useWindows.getState().focus(id);
    expect(useWindows.getState().windows[0]!.minimized).toBe(false);
    useWindows.getState().toggleMaximize(id);
    expect(useWindows.getState().windows[0]!.maximized).toBe(true);
    useWindows.getState().toggleMaximize(id);
    expect(useWindows.getState().windows[0]!.maximized).toBe(false);
    useWindows.getState().resize(id, 10, 10, 5, 6);
    const w = useWindows.getState().windows[0]!;
    expect([w.w, w.h, w.x, w.y]).toEqual([MIN_W, MIN_H, 5, 6]);
  });
});

describe('disposition du bureau', () => {
  beforeEach(() => useDesktop.getState().reset());

  it('ajoute en bas de grille, retire, plafonne', () => {
    const d = useDesktop.getState();
    d.hydrate([desk()]);
    const a = useDesktop.getState().add({ moduleId: 'm', mode: 'single', instanceId: 'i1' })!;
    const b = useDesktop.getState().add({ moduleId: 'm', mode: 'aggregate' })!;
    const [wa, wb] = useDesktop.getState().widgets;
    expect(wb!.y).toBe(wa!.y + wa!.h);
    expect(new Set([a, b]).size).toBe(2);
    useDesktop.getState().remove(a);
    expect(useDesktop.getState().widgets.map((w) => w.id)).toEqual([b]);
    useDesktop.getState().hydrate([desk(Array.from({ length: MAX_WIDGETS }, (_, i) => ({ id: `w${i}`, moduleId: 'm', mode: 'aggregate' as const, x: 0, y: i, w: 1, h: 1 })))]);
    expect(useDesktop.getState().add({ moduleId: 'm', mode: 'aggregate' })).toBeNull();
  });

  it('applyLayout : met à jour les positions, signale « changé » seulement si nécessaire', () => {
    const d = useDesktop.getState();
    d.hydrate([desk([{ id: 'a', moduleId: 'm', mode: 'aggregate', x: 0, y: 0, w: 4, h: 3, g: 2 }])]);
    const before = useDesktop.getState().widgets;
    expect(useDesktop.getState().applyLayout([{ i: 'a', x: 0, y: 0, w: 4, h: 3 }])).toBe(false);
    expect(useDesktop.getState().widgets).toBe(before); // même référence : aucun re-rendu ni sauvegarde
    expect(useDesktop.getState().applyLayout([{ i: 'a', x: 2, y: 1, w: 5, h: 2 }, { i: 'inconnu', x: 0, y: 0, w: 1, h: 1 }])).toBe(true);
    expect(useDesktop.getState().widgets[0]).toMatchObject({ x: 2, y: 1, w: 5, h: 2 });
  });
});

describe('notifications', () => {
  const ev = (id: string, severity: SystemEvent['severity'] = 'warning'): SystemEvent => ({ id, ts: new Date().toISOString(), type: 'x.y', severity, moduleId: null, instanceId: null, payload: {} });
  beforeEach(() => useNotifications.getState().reset());

  it('compte les non lus, dédoublonne, limite l\'historique et les toasts', () => {
    const n = useNotifications.getState();
    n.push(ev('1')); n.push(ev('1'));
    expect(useNotifications.getState().unread).toBe(1);
    for (let i = 2; i < 80; i++) useNotifications.getState().push(ev(String(i)));
    expect(useNotifications.getState().items).toHaveLength(50);
    expect(useNotifications.getState().toasts).toHaveLength(4);
    expect(useNotifications.getState().items[0]!.id).toBe('79');
    useNotifications.getState().markAllRead();
    expect(useNotifications.getState().unread).toBe(0);
    useNotifications.getState().dismissToast('79');
    expect(useNotifications.getState().toasts.map((t) => t.id)).not.toContain('79');
  });
});

describe('fenêtres : cycle de vie type barre des tâches', () => {
  beforeEach(() => useWindows.getState().reset());

  it('déduit windowType et toggleMinimize : réduit / restaure / focus', () => {
    const s = useWindows.getState();
    const a = s.open({ appId: 'workspace', moduleId: 'm' });
    const b = s.open({ appId: 'settings', moduleId: 'm' });
    const c = s.open({ appId: 'events' });
    const types = Object.fromEntries(useWindows.getState().windows.map((w) => [w.id, w.windowType]));
    expect(types).toEqual({ [a]: 'workspace', [b]: 'settings', [c]: 'system' });
    useWindows.getState().toggleMinimize(c); // au premier plan ⇒ réduit
    expect(useWindows.getState().windows.find((w) => w.id === c)!.minimized).toBe(true);
    useWindows.getState().toggleMinimize(c); // réduite ⇒ restaurée
    expect(useWindows.getState().windows.find((w) => w.id === c)!.minimized).toBe(false);
    useWindows.getState().toggleMinimize(a); // arrière-plan ⇒ focus, pas de réduction
    const wa = useWindows.getState().windows.find((w) => w.id === a)!;
    expect(wa.minimized).toBe(false);
    expect(wa.z).toBe(Math.max(...useWindows.getState().windows.map((w) => w.z)));
  });

  it('allowDuplicate crée une seconde fenêtre ; afficher le bureau bascule', () => {
    const s = useWindows.getState();
    s.open({ appId: 'workspace', moduleId: 'm', allowDuplicate: true });
    s.open({ appId: 'workspace', moduleId: 'm', allowDuplicate: true });
    expect(useWindows.getState().windows).toHaveLength(2);
    useWindows.getState().toggleShowDesktop();
    expect(useWindows.getState().windows.every((w) => w.minimized)).toBe(true);
    useWindows.getState().toggleShowDesktop();
    expect(useWindows.getState().windows.every((w) => !w.minimized)).toBe(true);
  });
});

describe('migration de grille', () => {
  it('convertit y/h des anciens widgets (sans g) vers la grille fine, une seule fois', async () => {
    const { migrateGrid } = await import('./desktop');
    const old = { id: 'a', moduleId: 'm', mode: 'aggregate' as const, x: 1, y: 2, w: 4, h: 3 };
    const m = migrateGrid(old);
    expect(m).toMatchObject({ x: 1, y: 8, w: 4, h: 12, g: 2 });
    expect(migrateGrid(m)).toBe(m);
  });
});
