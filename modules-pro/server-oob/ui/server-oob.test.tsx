import { describe, expect, it, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useServerOob';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  identity: { model: 'PowerEdge R730xd', serviceTag: 'SVC1234', serial: 'CN1', biosVersion: '2.19.0', bmcFirmware: '2.86', vendor: 'dell-idrac' },
  powerState: 'On', health: 'OK', ledOn: false,
  temps: [{ name: 'Inlet', kind: 'inlet', celsius: 22, critical: null, health: 'OK' }, { name: 'CPU1', kind: 'cpu', celsius: 45, critical: null, health: 'OK' }],
  fans: [{ name: 'Fan1A', rpm: 4440, pct: 25, health: 'OK', state: 'Enabled' }],
  power: { watts: 154, psus: [{ name: 'PS1', state: 'Enabled', health: 'OK', inputVolts: 230, outputWatts: null, capacityW: 750 }], volts: [] },
  storage: { controllers: [], drives: [] }, memory: [], sel: [],
  totals: { watts: 154, inletC: 22, exhaustC: 35, maxCpuC: 45, maxTempC: 45, avgRpm: 4440 },
  fanControl: { mode: 'auto', percent: null, latched: false, pending: false, supported: true, enabled: true, thresholdC: 75 },
  alerts: [], unavailable: [], ...over,
});
const apiFetch = vi.fn();
const SNAPS: Record<string, Snapshot> = { a: snap(), b: snap({ powerState: 'Off', totals: { watts: 100, inletC: 20, exhaustC: 30, maxCpuC: 55, maxTempC: 55, avgRpm: 3000 } }) };

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  useInstances: () => ({ data: [{ id: 'a', name: 'R730', enabled: true, status: 'ok' }, { id: 'b', name: 'X11', enabled: true, status: 'ok' }] }),
}));

beforeAll(async () => {
  // L'instance i18n globale est déjà initialisée par le SDK : on y fusionne les locales du module, comme le fait le cœur.
  await import('@ologicos/sdk'); // charge (et initialise) l'i18n du cœur
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:server-oob', fr, true, true);
  i18n.addResourceBundle('en', 'mod:server-oob', en, true, true);
  await i18n.changeLanguage('fr');
  apiFetch.mockImplementation(async (url: string) => {
    const id = /instances\/(\w+)\//.exec(url)?.[1] ?? 'a';
    if (url.endsWith('/latest')) return { snapshot: SNAPS[id] };
    if (url.includes('/history')) return { samples: [] };
    return { ok: true };
  });
});

describe('locales', () => {
  it('FR et EN ont exactement les mêmes clés', () => {
    const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
    expect(keys(fr).sort()).toEqual(keys(en).sort());
  });
});

describe('Widget', () => {
  it('mode instance unique : watts, température max, RPM, état', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('oob-watts')).toHaveTextContent('154 W');
    expect(screen.getByTestId('oob-power')).toHaveTextContent('Allumé');
    expect(screen.getByText('4440 tr/min')).toBeInTheDocument();
  });
  it('mode consolidé : somme des watts et une ligne par serveur', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" />);
    await waitFor(() => expect(screen.getByTestId('oob-total-watts')).toHaveTextContent('254 W'));
    expect(screen.getAllByTestId('oob-row')).toHaveLength(2);
  });
});

describe('Thermal', () => {
  it('affiche la règle de sécurité et envoie le mode manuel avec le pourcentage', async () => {
    const { default: Thermal } = await import('./tabs/Thermal');
    const onChanged = vi.fn();
    render(<Thermal snapshot={snap()} instanceId="a" canAct onChanged={onChanged} />);
    expect(screen.getByTestId('oob-rule')).toHaveTextContent('75 °C');
    expect(screen.getByTestId('oob-slider')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Manuel'));
    fireEvent.change(screen.getByTestId('oob-slider'), { target: { value: '60' } });
    fireEvent.click(screen.getByTestId('oob-fan-apply'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/server-oob/instances/a/fans', { method: 'POST', json: { mode: 'manual', percent: 60 } }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });
  it('contrôle désactivé ou verrou fail-safe : formulaire bloqué et explication visible', async () => {
    const { default: Thermal } = await import('./tabs/Thermal');
    const s = snap(); s.fanControl = { ...s.fanControl, enabled: false, latched: true };
    render(<Thermal snapshot={s} instanceId="a" canAct onChanged={() => undefined} />);
    expect(screen.getByText(/désactivé sur cette instance/)).toBeInTheDocument();
    expect(screen.getByTestId('oob-latched')).toBeInTheDocument();
    expect(screen.getByTestId('oob-fan-apply')).toBeDisabled();
  });
});

describe('Actions rapides', () => {
  it('l\'alimentation exige une confirmation avant tout appel', async () => {
    const { default: QuickActions } = await import('./components/QuickActions');
    apiFetch.mockClear();
    render(<QuickActions instanceId="a" snapshot={snap()} onChanged={() => undefined} />);
    fireEvent.click(screen.getByTestId('oob-power-btn'));
    expect(screen.getByTestId('oob-confirm')).toBeInTheDocument();
    expect(apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/server-oob/instances/a/power', { method: 'POST', json: { action: 'GracefulShutdown' } }));
  });
});
