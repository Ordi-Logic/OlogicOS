import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import { parseKioskParams, useKiosk, KIOSK_RESUME_MS } from '../../store/kiosk';
import { useDesktop } from '../../store/desktop';
import { useDesktopAlertsStore } from '../../store/desktopAlerts';
import { desk } from '../../store/testing';
import { useKioskActivity, useKioskCriticalLock, useKioskCycle } from './useKioskCycle';
import { useWakeLock } from './useWakeLock';
import { KioskOverlay } from './KioskOverlay';
import { shortcutTarget } from '../useDesktopShortcuts';
import type { SystemEvent, WidgetEntry } from '../../types';

const widget = (id: string, moduleId: string): WidgetEntry => ({ id, moduleId, mode: 'aggregate', x: 0, y: 0, w: 4, h: 3 });
const desktops = () => [desk([widget('a', 'm1')], { id: 'd1', order: 0 }), desk([widget('b', 'm2')], { id: 'd2', name: 'Réseau', order: 1 }), desk([], { id: 'd3', name: 'ZFS', order: 2 })];
const event = (over: Partial<SystemEvent> = {}): SystemEvent => ({ id: 'e1', ts: '2026-01-01T00:00:00Z', type: 'm2.down', severity: 'critical', moduleId: 'm2', instanceId: 'i1', payload: {}, ...over });

beforeEach(() => {
  localStorage.clear();
  useDesktop.getState().reset(); useDesktop.getState().hydrate(desktops());
  useDesktopAlertsStore.getState().reset();
  useKiosk.setState({ active: false, paused: false, chromeVisible: false, wakeLock: 'idle', cycle: true, intervalSec: 20, lockOnCritical: false });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('parseKioskParams', () => {
  it('lit kiosk/cycle/interval', () => {
    expect(parseKioskParams('?kiosk=true&cycle=true&interval=20')).toEqual({ cycle: true, intervalSec: 20 });
    expect(parseKioskParams('?kiosk=1&cycle=false')).toEqual({ cycle: false });
  });
  it('absent ou non vrai ⇒ null', () => {
    expect(parseKioskParams('')).toBeNull();
    expect(parseKioskParams('?kiosk=false')).toBeNull();
    expect(parseKioskParams('?kiosk=yes')).toBeNull();
    expect(parseKioskParams('?cycle=true&interval=20')).toBeNull();
  });
  it('valeurs hostiles ignorées, intervalle borné', () => {
    expect(parseKioskParams('?kiosk=true&interval=abc')).toEqual({});
    expect(parseKioskParams('?kiosk=true&interval=-5')).toEqual({});
    expect(parseKioskParams('?kiosk=true&interval=1e9')).toEqual({});
    expect(parseKioskParams('?kiosk=true&interval=1')).toEqual({ intervalSec: 5 });
    expect(parseKioskParams('?kiosk=true&interval=99999')).toEqual({ intervalSec: 600 });
    expect(parseKioskParams('?kiosk=true&cycle=<script>')).toEqual({});
  });
  it('enter applique les paramètres et mémorise les préférences ; setPrefs borne l\'intervalle', () => {
    useKiosk.getState().enter({ cycle: false, intervalSec: 45 });
    expect(useKiosk.getState()).toMatchObject({ active: true, cycle: false, intervalSec: 45 });
    expect(JSON.parse(localStorage.getItem('ologicos.kiosk.prefs')!)).toMatchObject({ cycle: false, intervalSec: 45 });
    useKiosk.getState().setPrefs({ intervalSec: 99999 });
    expect(useKiosk.getState().intervalSec).toBe(600);
  });
});

describe('rotation automatique', () => {
  it('fait défiler les bureaux toutes les N secondes, cycliquement', () => {
    vi.useFakeTimers();
    useKiosk.getState().enter({ intervalSec: 20 });
    renderHook(() => useKioskCycle());
    act(() => { vi.advanceTimersByTime(19_999); });
    expect(useDesktop.getState().activeId).toBe('d1');
    act(() => { vi.advanceTimersByTime(1); });
    expect(useDesktop.getState().activeId).toBe('d2');
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useDesktop.getState().activeId).toBe('d3');
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useDesktop.getState().activeId).toBe('d1');
  });

  it('inactive avec un seul bureau, sans l\'option cycle, ou hors mode Kiosque', () => {
    vi.useFakeTimers();
    useKiosk.getState().enter({ cycle: false });
    const { result } = renderHook(() => useKioskCycle());
    expect(result.current.running).toBe(false);
    act(() => { vi.advanceTimersByTime(120_000); });
    expect(useDesktop.getState().activeId).toBe('d1');
    useKiosk.getState().exit(); useKiosk.getState().setPrefs({ cycle: true });
    expect(renderHook(() => useKioskCycle()).result.current.running).toBe(false);
  });

  it('pause à l\'activité (mouvement réel, pas de tremblement), reprise après inactivité', () => {
    vi.useFakeTimers();
    useKiosk.getState().enter({ intervalSec: 20 });
    renderHook(() => { useKioskActivity(); return useKioskCycle(); });
    act(() => { fireEvent.pointerMove(window, { clientX: 100, clientY: 100 }); });
    expect(useKiosk.getState()).toMatchObject({ paused: true, chromeVisible: true });
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(useKiosk.getState().chromeVisible).toBe(false);
    act(() => { vi.advanceTimersByTime(KIOSK_RESUME_MS - 3_000 - 1); fireEvent.pointerMove(window, { clientX: 101, clientY: 101 }); }); // jitter ignoré
    act(() => { vi.advanceTimersByTime(1); });
    expect(useKiosk.getState().paused).toBe(false);
    expect(useDesktop.getState().activeId).toBe('d1');
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useDesktop.getState().activeId).toBe('d2');
  });

  it('verrou sur alerte critique : bascule sur le bureau concerné et suspend la rotation jusqu\'à l\'acquittement', () => {
    vi.useFakeTimers();
    useKiosk.getState().enter({ intervalSec: 20 }); useKiosk.getState().setPrefs({ lockOnCritical: true });
    const { result } = renderHook(() => { useKioskCriticalLock(); return useKioskCycle(); });
    act(() => { useDesktopAlertsStore.getState().ingest(event()); });
    expect(useDesktop.getState().activeId).toBe('d2');
    expect(result.current.locked).toBe(true);
    act(() => { vi.advanceTimersByTime(120_000); });
    expect(useDesktop.getState().activeId).toBe('d2');
    act(() => { useDesktopAlertsStore.getState().ack('m2|i1'); });
    expect(result.current.locked).toBe(false);
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useDesktop.getState().activeId).toBe('d3');
  });

  it('sans l\'option, une alerte ne change ni le bureau ni la rotation', () => {
    useKiosk.getState().enter();
    const { result } = renderHook(() => { useKioskCriticalLock(); return useKioskCycle(); });
    act(() => { useDesktopAlertsStore.getState().ingest(event()); });
    expect(useDesktop.getState().activeId).toBe('d1');
    expect(result.current.locked).toBe(false);
  });
});

describe('Screen Wake Lock', () => {
  const fakeApi = () => {
    const release = vi.fn(async () => undefined);
    const request = vi.fn(async () => ({ release, addEventListener: vi.fn() }));
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { wakeLock: { request } }));
    return { request, release };
  };

  it('acquiert à l\'entrée, libère à la sortie', async () => {
    const { request, release } = fakeApi();
    const { unmount } = renderHook(() => useWakeLock());
    expect(request).not.toHaveBeenCalled();
    await act(async () => { useKiosk.getState().enter(); });
    expect(request).toHaveBeenCalledWith('screen');
    expect(useKiosk.getState().wakeLock).toBe('active');
    await act(async () => { useKiosk.getState().exit(); });
    expect(release).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('ré-acquiert au retour de l\'onglet', async () => {
    const { request } = fakeApi();
    renderHook(() => useWakeLock());
    await act(async () => { useKiosk.getState().enter(); });
    // Le navigateur a libéré le verrou à la mise en arrière-plan : le sentinel connaît l'événement « release ».
    const sentinel = (await request.mock.results[0]!.value) as { addEventListener: ReturnType<typeof vi.fn> };
    await act(async () => { (sentinel.addEventListener.mock.calls[0]![1] as () => void)(); document.dispatchEvent(new Event('visibilitychange')); });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('API absente ⇒ « unsupported » ; refus ⇒ « failed » ; le kiosque reste actif', async () => {
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { wakeLock: undefined }));
    renderHook(() => useWakeLock());
    await act(async () => { useKiosk.getState().enter(); });
    expect(useKiosk.getState()).toMatchObject({ wakeLock: 'unsupported', active: true });
    await act(async () => { useKiosk.getState().exit(); });
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { wakeLock: { request: vi.fn(async () => { throw new Error('NotAllowedError'); }) } }));
    await act(async () => { useKiosk.getState().enter(); });
    expect(useKiosk.getState()).toMatchObject({ wakeLock: 'failed', active: true });
  });
});

describe('KioskOverlay', () => {
  it('bandeau : bureau actif, alertes critiques, acquittement, sortie par Échap', () => {
    useKiosk.getState().enter();
    render(<QueryClientProvider client={new QueryClient()}><KioskOverlay /></QueryClientProvider>);
    expect(screen.getByTestId('kiosk-desktop-name')).toHaveTextContent('Principal');
    expect(screen.getByTestId('kiosk-alerts')).toHaveTextContent(/aucune alerte critique|no critical alerts/i);
    expect(screen.getByTestId('kiosk-progress')).toBeInTheDocument();
    act(() => { useDesktopAlertsStore.getState().ingest(event()); });
    expect(screen.getByTestId('kiosk-alerts')).toHaveTextContent('m2');
    fireEvent.click(screen.getByTestId('kiosk-ack'));
    expect(screen.getByTestId('kiosk-alerts')).toHaveTextContent(/aucune alerte critique|no critical alerts/i);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useKiosk.getState().active).toBe(false);
  });

  it('pas de barre de progression sans rotation ; réglages persistés', () => {
    useKiosk.getState().enter({ cycle: false });
    render(<QueryClientProvider client={new QueryClient()}><KioskOverlay /></QueryClientProvider>);
    expect(screen.queryByTestId('kiosk-progress')).toBeNull();
    fireEvent.click(screen.getByTestId('kiosk-settings'));
    fireEvent.click(screen.getByTestId('kiosk-cycle'));
    fireEvent.click(screen.getByTestId('kiosk-lock'));
    expect(useKiosk.getState()).toMatchObject({ cycle: true, lockOnCritical: true });
    expect(screen.getByTestId('kiosk-progress')).toBeInTheDocument();
  });
});

describe('raccourcis clavier', () => {
  const k = (code: string, over: Partial<KeyboardEvent> = {}) => shortcutTarget({ ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, code, ...over });
  it('Ctrl+Alt+flèches et Ctrl+Alt+1..8 (par code physique)', () => {
    expect(k('ArrowLeft')).toEqual({ delta: -1 });
    expect(k('ArrowRight')).toEqual({ delta: 1 });
    expect(k('Digit1')).toEqual({ index: 0 });
    expect(k('Digit8')).toEqual({ index: 7 });
    expect(k('Numpad3')).toEqual({ index: 2 });
  });
  it('ignore les autres combinaisons', () => {
    expect(k('Digit9')).toBeNull();
    expect(k('Digit0')).toBeNull();
    expect(k('KeyA')).toBeNull();
    expect(k('ArrowLeft', { altKey: false })).toBeNull();
    expect(k('ArrowLeft', { ctrlKey: false })).toBeNull();
    expect(k('ArrowLeft', { shiftKey: true })).toBeNull();
  });
});
