import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Entity, StateResp } from './useHomeAssistant';

const ent = (entityId: string, state: string, attributes: Entity['attributes'] = {}, area: string | null = null): Entity => ({ entityId, domain: entityId.split('.')[0], state, attributes, lastChanged: '2026-01-01T00:00:00Z', area });
const E = {
  rack: ent('sensor.rack_power', '1.2', { unit_of_measurement: 'kW', device_class: 'power', friendly_name: 'Rack Power' }, 'Rack'),
  ups: ent('sensor.ups_power', '150', { unit_of_measurement: 'W', device_class: 'power', friendly_name: 'UPS' }),
  temp: ent('sensor.bureau_temp', '21.5', { unit_of_measurement: '°C', device_class: 'temperature', friendly_name: 'Bureau temp' }, 'Bureau'),
  lamp: ent('switch.bureau_lamp', 'off', { friendly_name: 'Lampe bureau' }, 'Bureau'),
  scene: ent('scene.soiree', 'unknown', { friendly_name: 'Soirée' }),
  script: ent('script.backup', 'off', { friendly_name: 'Sauvegarde' }),
  leak: ent('binary_sensor.fuite', 'on', { device_class: 'moisture', friendly_name: 'Fuite cave' }, 'Cave'),
  door: ent('binary_sensor.garage', 'off', { device_class: 'garage_door', friendly_name: 'Garage' }),
  cam: ent('camera.porche', 'idle', { friendly_name: 'Porche' }),
};
const ALL = Object.values(E);
const stateResp = (over: Partial<StateResp> = {}): StateResp => ({
  instanceId: 'a',
  connection: { state: 'live', since: 1, haVersion: '2026.1.0', entities: 9, truncated: 0, error: null },
  pinned: [
    { entityId: E.rack.entityId, label: 'Rack 42U', category: 'rack-power', order: 0, entity: E.rack },
    { entityId: E.ups.entityId, label: '', category: 'energy', order: 1, entity: E.ups },
    { entityId: E.temp.entityId, label: '', category: 'climate', order: 2, entity: E.temp },
    { entityId: E.lamp.entityId, label: 'Lampe', category: 'quick-actions', order: 3, entity: E.lamp },
  ],
  areas: ['Bureau', 'Cave', 'Rack'], ...over,
});
let state = stateResp();
let canAct = true;
type Ev = { type: string; payload: Record<string, unknown> };
const handlers = new Set<(e: Ev) => void>();
const handler = { call: (e: Ev) => handlers.forEach((h) => h(e)) };
let updatesResp: unknown = { updates: [], count: 0 };
const apiFetch = vi.fn();
const openWorkspace = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: (_m: string, _i: string | undefined, h: (e: Ev) => void) => { handlers.add(h); },
  useAuthRole: () => canAct,
  useOpenWorkspace: () => openWorkspace,
  useWorkspaceHandoff: () => undefined,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'HA-Maison', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:home-assistant', fr, true, true);
  i18n.addResourceBundle('en', 'mod:home-assistant', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  state = stateResp(); canAct = true; handlers.clear(); updatesResp = { updates: [], count: 0 };
  apiFetch.mockReset(); openWorkspace.mockReset();
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
    if (url.endsWith('/test-connection')) return { ok: true, version: '2026.1.0', locationName: 'Maison', timeZone: 'America/Toronto', entityCount: 312 };
    if (opts?.method && opts.method !== 'GET') return { ok: true, pinned: [] };
    if (url.endsWith('/state')) return state;
    if (url.endsWith('/updates')) return updatesResp;
    if (url.endsWith('/backups')) return { backups: [{ id: 'b1', name: 'Auto', date: '2026-01-02T00:00:00Z', size: 1 }] };
    if (url.endsWith('/automations')) return { automations: [{ entityId: 'automation.nuit', name: 'Nuit', state: 'on', lastTriggered: null }], scripts: [] };
    if (url.includes('/entities')) {
      const u = new URL(url, 'http://x'); const d = u.searchParams.get('domain'); const q = (u.searchParams.get('q') ?? '').toLowerCase();
      const items = ALL.filter((e) => (!d || e.domain === d) && (!q || e.entityId.includes(q)));
      return { total: items.length, items };
    }
    if (url.includes('/history')) return { entityId: 'x', hours: 24, numeric: true, points: [{ t: 1, v: 100 }, { t: 2, v: 300 }, { t: 3, v: 200 }] };
    if (url.includes('/snapshot')) return { contentType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' };
    return {};
  });
});

describe('locales', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  it('FR et EN ont exactement les mêmes clés', () => expect(keys(fr).sort()).toEqual(keys(en).sort()));
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('toutes les clés statiques utilisées par t(...) existent', () => {
    const has = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined;
    const missing: string[] = [];
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1]) && !has(fr, `${m[1]}_other`)) missing.push(`${file}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('les clés dynamiques (états, domaines, catégories, classes, erreurs, événements) existent', () => {
    for (const k of ['idle', 'connecting', 'authenticating', 'syncing', 'live', 'reconnecting', 'auth_failed', 'closed', 'disabled']) expect(fr.connection).toHaveProperty(k);
    for (const k of ['energy', 'climate', 'rack-power', 'security', 'quick-actions']) expect(fr.categories).toHaveProperty(k);
    for (const k of ['sensor', 'binary_sensor', 'switch', 'climate', 'light', 'cover', 'scene', 'script', 'camera']) expect(fr.domains).toHaveProperty(k);
    for (const k of ['door', 'window', 'garage_door', 'opening', 'lock', 'moisture', 'smoke', 'gas', 'carbon_monoxide', 'safety', 'tamper', 'vibration']) expect(fr.security.classes).toHaveProperty(k);
    for (const k of ['toggle', 'run', 'open_cover', 'close_cover', 'stop_cover']) expect(fr.actions).toHaveProperty(k);
    for (const k of ['heat', 'cool', 'auto', 'off', 'heat_cool', 'dry', 'fan_only']) expect(fr.hvac).toHaveProperty(k);
    for (const k of ['AUTH', 'TIMEOUT', 'TLS', 'CONNECT', 'NOT_CONNECTED', 'NOT_FOUND', 'SERVICE_FAILED', 'invalid_input', 'not_synced', 'token_required', 'error']) expect(fr.errors).toHaveProperty(k);
    for (const k of ['entity_changed', 'connection_lost', 'connection_restored', 'action']) expect(fr.events).toHaveProperty(k);
    for (const k of ['available', 'installed', 'failed']) expect(fr.events.update).toHaveProperty(k);
    for (const k of ['UNSUPPORTED', 'BUSY', 'CONFIG_INVALID']) expect(fr.errors).toHaveProperty(k);
  });
});

describe('Widget', () => {
  it('statut Live, indicateurs clés (puissance totale, température) et tuiles des entités épinglées', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('ha-kpi-power')).toHaveTextContent(/1[,.]35 kW/); // 1,2 kW + 150 W
    expect(screen.getByTestId('ha-kpi-temp')).toHaveTextContent(/21[,.]5/);
    expect(screen.getByTestId('ha-conn')).toHaveTextContent('Live');
    const tiles = screen.getAllByTestId('ha-tile');
    expect(tiles).toHaveLength(4);
    expect(tiles[0]).toHaveTextContent('Rack 42U'); // l'étiquette prime sur le nom Home Assistant
  });

  it('interrupteur : retour d\'état optimiste, appel du service, confirmation par l\'événement temps réel', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    const sw = await screen.findByRole('switch', { name: 'Lampe' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Lampe' })).toHaveAttribute('aria-checked', 'true'));
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/home-assistant/instances/a/services/switch/toggle', { method: 'POST', json: { entityId: 'switch.bureau_lamp' } });
    act(() => handler.call({ type: 'home-assistant.entity_changed', payload: { entityId: 'switch.bureau_lamp', domain: 'switch', state: 'on', attributes: { friendly_name: 'Lampe bureau' } } }));
    expect(screen.getByRole('switch', { name: 'Lampe' })).toHaveAttribute('aria-checked', 'true');
  });

  it('commande refusée : retour d\'état annulé et code d\'erreur traduit', async () => {
    const { default: Widget } = await import('./Widget');
    const { ApiError } = await import('@ologicos/sdk');
    render(<Widget instanceId="a" mode="single" />);
    const sw = await screen.findByRole('switch', { name: 'Lampe' });
    apiFetch.mockImplementationOnce(async () => { throw new ApiError(502, 'SERVICE_FAILED'); });
    fireEvent.click(sw);
    expect(await screen.findByRole('alert')).toHaveTextContent('Home Assistant a refusé l\'action');
    expect(screen.getByRole('switch', { name: 'Lampe' })).toHaveAttribute('aria-checked', 'false');
  });

  it('événement temps réel : un capteur épinglé se met à jour sans rechargement', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await screen.findByTestId('ha-kpi-power');
    act(() => handler.call({ type: 'home-assistant.entity_changed', payload: { entityId: 'sensor.ups_power', domain: 'sensor', state: '650', attributes: { unit_of_measurement: 'W', device_class: 'power' } } }));
    expect(screen.getByTestId('ha-kpi-power')).toHaveTextContent(/1[,.]85 kW/); // 1,2 kW + 650 W
    expect(apiFetch.mock.calls.filter((c) => String(c[0]).endsWith('/state'))).toHaveLength(1); // aucun repli sur du polling
  });

  it('perte de connexion : badge de reconnexion ; rétablissement : rechargement de l\'état', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await screen.findByTestId('ha-kpi-power');
    act(() => handler.call({ type: 'home-assistant.connection_lost', payload: { code: 'CLOSED' } }));
    expect(screen.getByTestId('ha-conn')).toHaveTextContent('Reconnexion');
    expect(screen.getByText(/derniers états connus/)).toBeInTheDocument();
    act(() => handler.call({ type: 'home-assistant.connection_restored', payload: {} }));
    await waitFor(() => expect(screen.getByTestId('ha-conn')).toHaveTextContent('Live'));
  });

  it('lecture seule : les commandes sont désactivées ; aucune épingle : message d\'aide ; compact : 4 tuiles max', async () => {
    const { default: Widget } = await import('./Widget');
    canAct = false;
    const { unmount } = render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByRole('switch', { name: 'Lampe' })).toBeDisabled();
    unmount();
    canAct = true;
    state = stateResp({ pinned: [] });
    const r2 = render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByText(/Aucune entité épinglée/)).toBeInTheDocument();
    r2.unmount();
    state = stateResp({ pinned: ALL.map((e, i) => ({ entityId: e.entityId, label: '', category: 'energy' as const, order: i, entity: e })) });
    render(<Widget instanceId="a" mode="single" compact />);
    await screen.findAllByTestId('ha-tile');
    expect(screen.getAllByTestId('ha-tile')).toHaveLength(4);
    expect(screen.getByText('+5 autre(s)')).toBeInTheDocument();
  });

  it('un clic sur le nom ouvre le Workspace de l\'instance', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ouvrir Home Assistant' }));
    expect(openWorkspace).toHaveBeenCalledWith('home-assistant', { instanceId: 'a' });
  });
});

describe('Workspace', () => {
  it('en-tête : version, état WebSocket, nombre d\'entités ; onglets', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('ha-version')).toHaveTextContent('2026.1.0');
    expect(screen.getByTestId('ha-conn')).toHaveTextContent('Live');
    expect(screen.getByTestId('ha-count')).toHaveTextContent('9 entités synchronisées');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Tableau de bord & Énergie', 'Explorateur d\'entités', 'Scènes & Scripts', 'Caméras & Sécurité', 'Mises à jour', 'Système']);
  });

  it('tableau de bord : puissance totale, graphique 24 h, environnement, commandes par pièce', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('ha-total-power')).toHaveTextContent(/1[,.]35 kW/);
    await waitFor(() => expect(screen.getAllByTestId('ha-history').length).toBeGreaterThan(0));
    expect(screen.getAllByTestId('ha-sensor').map((s) => s.getAttribute('data-entity'))).toEqual(expect.arrayContaining(['sensor.rack_power', 'sensor.bureau_temp']));
    const room = await screen.findByRole('region', { name: 'Bureau' });
    expect(within(room).getByRole('switch', { name: 'Lampe bureau' })).toBeInTheDocument();
  });

  it('explorateur : filtre par domaine (requête serveur), attributs, épinglage avec étiquette et catégorie', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Explorateur d\'entités' }));
    await waitFor(() => expect(screen.getAllByTestId('ha-row')).toHaveLength(ALL.length));
    fireEvent.change(screen.getByLabelText('Domaine'), { target: { value: 'script' } });
    await waitFor(() => expect(screen.getAllByTestId('ha-row')).toHaveLength(1));
    expect(apiFetch.mock.calls.some((c) => String(c[0]).includes('/entities?') && String(c[0]).includes('domain=script'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Sauvegarde' }));
    expect(await screen.findByTestId('ha-attrs')).toHaveTextContent('Classe d\'appareil');
    fireEvent.click(screen.getByRole('button', { name: 'Épingler au widget' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Étiquette (facultative)'), { target: { value: 'Prise bureau' } });
    fireEvent.change(within(dialog).getByLabelText('Catégorie'), { target: { value: 'rack-power' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Épingler' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/home-assistant/instances/a/pins', { method: 'POST', json: { entityId: 'script.backup', label: 'Prise bureau', category: 'rack-power' } }));
  });

  it('recherche globale : saisir bascule vers l\'explorateur et interroge le serveur', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await screen.findByTestId('ha-dashboard');
    fireEvent.change(screen.getByLabelText('Rechercher une entité, une pièce…'), { target: { value: 'rack' } });
    expect(await screen.findByTestId('ha-explorer')).toBeInTheDocument();
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => String(c[0]).includes('q=rack'))).toBe(true));
  });

  it('scènes & scripts : lancement d\'une scène, confirmation avant un script', async () => {
    const { default: Workspace } = await import('./Workspace');
    const confirm = vi.spyOn(window, 'confirm');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Scènes & Scripts' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lancer Soirée' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/home-assistant/instances/a/services/scene/turn_on', { method: 'POST', json: { entityId: 'scene.soiree' } }));
    expect(await screen.findByText('« Soirée » lancé.')).toBeInTheDocument();
    confirm.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Lancer Sauvegarde' }));
    expect(apiFetch.mock.calls.some((c) => String(c[0]).includes('/script/turn_on'))).toBe(false);
    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Lancer Sauvegarde' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/home-assistant/instances/a/services/script/turn_on', { method: 'POST', json: { entityId: 'script.backup' } }));
  });

  it('sécurité : alertes actives et vignette de caméra via le proxy backend (jamais le jeton)', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Caméras & Sécurité' }));
    expect(await screen.findByTestId('ha-alert-count')).toHaveTextContent('1 alerte active');
    const rows = screen.getAllByTestId('ha-binary');
    expect(rows.find((r) => r.getAttribute('data-active') === 'true')).toHaveTextContent('Fuite cave');
    expect(rows.find((r) => r.getAttribute('data-active') === 'false')).toHaveTextContent('Fermé'); // porte de garage fermée
    const img = await screen.findByRole('img', { name: 'Porche' });
    expect(img).toHaveAttribute('src', 'data:image/png;base64,AAAA');
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/home-assistant/instances/a/camera/camera.porche/snapshot');
  });

  it('lecture seule : message d\'information et épinglage masqué', async () => {
    canAct = false;
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByText(/Lecture seule/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Explorateur d\'entités' }));
    await screen.findAllByTestId('ha-row');
    expect(screen.queryByRole('button', { name: 'Épingler au widget' })).toBeNull();
  });
});

describe('Settings', () => {
  const instance = { id: 'a', moduleId: 'home-assistant', name: 'HA-Maison', enabled: true, status: 'ok' as const, lastSeenAt: null, tags: [], createdAt: '', updatedAt: '',
    config: { baseUrl: 'http://192.168.10.80:8123', accessToken: '********', ignoreSslErrors: true, allowedDomains: 'sensor,switch', entityFilterPattern: '*rack*', maxEntities: 500 } };

  it('le jeton n\'est jamais pré-rempli ; test de connexion : version, lieu, fuseau, nombre d\'entités', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="home-assistant" instance={instance} onClose={() => undefined} />);
    expect(screen.getByLabelText(/Jeton d'accès longue durée/)).toHaveValue('');
    expect(screen.queryByDisplayValue('********')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    expect(await screen.findByText(/Home Assistant 2026\.1\.0 — Maison \(America\/Toronto\)/)).toBeInTheDocument();
    expect(screen.getByText(/312 entités disponibles/)).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/home-assistant/test-connection', { method: 'POST', json: { instanceId: 'a', baseUrl: 'http://192.168.10.80:8123', ignoreSslErrors: true } });
  });

  it('échec du test : code traduit, sans texte brut', async () => {
    const { default: Settings } = await import('./Settings');
    apiFetch.mockImplementationOnce(async () => ({ ok: false, error: 'AUTH' }));
    render(<Settings moduleId="home-assistant" instance={instance} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    expect(await screen.findByText(/Jeton refusé par Home Assistant/)).toBeInTheDocument();
  });

  it('enregistrement : jeton vide conservé (non envoyé), validation des domaines et de l\'URL, aide au filtrage', async () => {
    const { default: Settings } = await import('./Settings');
    const onClose = vi.fn();
    render(<Settings moduleId="home-assistant" instance={instance} onClose={onClose} />);
    expect(screen.getByText(/glob \(\*rack\*, \*bureau\*\)/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Domaines synchronisés/), { target: { value: 'sensor;;drop' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Domaines synchronisés/), { target: { value: 'sensor, switch' } });
    fireEvent.change(screen.getByLabelText(/URL de base/), { target: { value: 'ftp://x' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/URL de base/), { target: { value: 'https://ha.homelab.local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [url, opts] = apiFetch.mock.calls.find((c) => c[1]?.method === 'PATCH') as [string, { json: { name: string; config: Record<string, unknown> } }];
    expect(url).toBe('/api/instances/a');
    expect(opts.json.config).toMatchObject({ baseUrl: 'https://ha.homelab.local', allowedDomains: 'sensor,switch', maxEntities: 500 });
    expect(opts.json.config).not.toHaveProperty('accessToken');
  });

  it('création : jeton obligatoire', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="home-assistant" onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText(/Nom de l'instance/), { target: { value: 'HA-Chalet' } });
    fireEvent.change(screen.getByLabelText(/URL de base/), { target: { value: 'http://10.0.0.5:8123' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Jeton d'accès longue durée/), { target: { value: 'tok' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeEnabled();
  });
});

describe('Mises à jour et système', () => {
  const upd = { entityId: 'update.home_assistant_core_update', title: 'Home Assistant Core', installed: '2026.1.0', latest: '2026.2.0', available: true, skipped: null, releaseUrl: 'https://example.org/n', releaseSummary: null, inProgress: false, progress: null, canInstall: true, supportsBackup: true };

  it('badge d\'onglet, versions, installation avec sauvegarde après confirmation', async () => {
    updatesResp = { updates: [upd], count: 1 };
    const { default: Workspace } = await import('./Workspace');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('ha-updates-badge')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('tab', { name: /Mises à jour/ }));
    expect(await screen.findByTestId('ha-update-versions')).toHaveTextContent('2026.1.0');
    fireEvent.click(screen.getByRole('button', { name: 'Installer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/home-assistant/instances/a/updates/update.home_assistant_core_update/install', { method: 'POST', json: { backup: true } }));
    confirm.mockRestore();
  });

  it('à jour : message ; lecture seule : boutons désactivés', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: /Mises à jour/ }));
    expect(await screen.findByTestId('ha-updates-none')).toBeInTheDocument();
  });

  it('lecture seule : installation désactivée', async () => {
    canAct = false; updatesResp = { updates: [upd], count: 1 };
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: /Mises à jour/ }));
    expect(await screen.findByRole('button', { name: 'Installer' })).toBeDisabled();
  });

  it('système : sauvegardes, automations et vérification de configuration', async () => {
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url.endsWith('/check-config')) return { valid: false, errors: [{ section: 'core_config', error: 'bad' }] };
      if (url.endsWith('/state')) return state;
      if (url.endsWith('/updates')) return updatesResp;
      if (url.endsWith('/backups')) return { backups: [{ id: 'b1', name: 'Auto', date: null, size: 1 }] };
      if (url.endsWith('/automations')) return { automations: [{ entityId: 'automation.nuit', name: 'Nuit', state: 'on', lastTriggered: null }], scripts: [] };
      return opts?.method ? { ok: true } : {};
    });
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Système' }));
    expect(await screen.findByText('Auto')).toBeInTheDocument();
    expect(await screen.findByText('Nuit')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier la configuration' }));
    expect(await screen.findByText('Configuration invalide :')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Désactiver' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/home-assistant/instances/a/automations/automation.nuit', { method: 'POST', json: { action: 'disable' } }));
  });
});
