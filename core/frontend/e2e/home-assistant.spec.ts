// E2E du module REEL home-assistant : faux Home Assistant (HTTP + WebSocket sur le même port) lancé par le test,
// bureau (widget), espace de travail, temps réel Socket.io de bout en bout, perte / reprise de connexion, MCP, secrets.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { expect, test, type Page } from '@playwright/test';
import { openApp, launcherHas } from './helpers';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BACKEND = 'http://127.0.0.1:3101';
const MCP_KEY = 'e2e-mcp-root-key-0123456789-abc';
const TOKEN = 'e2e-ha-very-secret-token';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

type St = { entity_id: string; state: string; attributes: Record<string, unknown>; last_changed: string };
const st = (entity_id: string, state: string, attributes: Record<string, unknown> = {}): St => ({ entity_id, state, attributes, last_changed: '2026-01-01T00:00:00Z' });

/** Faux Home Assistant : auth_required → auth → auth_ok, get_states, registres, subscribe_events, call_service, ping. */
async function fakeHa() {
  const states = new Map<string, St>([
    st('sensor.rack_power', '1.2', { unit_of_measurement: 'kW', device_class: 'power', friendly_name: 'Rack Power' }),
    st('sensor.bureau_temp', '21.5', { unit_of_measurement: '°C', device_class: 'temperature', friendly_name: 'Bureau temp' }),
    st('switch.rack_pdu', 'off', { friendly_name: 'PDU rack' }),
    st('binary_sensor.fuite_cave', 'on', { device_class: 'moisture', friendly_name: 'Fuite cave' }),
    st('camera.porche', 'idle', { friendly_name: 'Porche' }),
    st('scene.soiree', 'unknown', { friendly_name: 'Soirée' }),
    st('script.backup', 'off', { friendly_name: 'Sauvegarde nocturne' }),
  ].map((s) => [s.entity_id, s]));
  const world = { states, sockets: new Set<WebSocket>(), calls: [] as { domain: string; service: string; entity?: string; data: unknown }[], subId: 0, authCount: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (code: number, data: unknown, type = 'application/json') => { res.statusCode = code; res.setHeader('content-type', type); res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, 'Unauthorized', 'text/plain');
    if (url.pathname === '/api/') return send(200, { message: 'API running.' });
    if (url.pathname === '/api/config') return send(200, { version: '2026.1.0', location_name: 'Maison', time_zone: 'America/Toronto' });
    if (url.pathname === '/api/states') return send(200, [...states.values()]);
    if (url.pathname.startsWith('/api/history/period/')) return send(200, [[{ state: '1.0', last_changed: '2026-01-01T00:00:00Z' }, { state: '1.4', last_changed: '2026-01-01T01:00:00Z' }]]);
    if (url.pathname.startsWith('/api/camera_proxy/')) return send(200, PNG, 'image/png');
    send(404, 'nf', 'text/plain');
  });
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const push = (s: St) => {
    const old = states.get(s.entity_id) ?? null;
    states.set(s.entity_id, s);
    for (const ws of world.sockets) ws.send(JSON.stringify({ id: world.subId, type: 'event', event: { event_type: 'state_changed', data: { entity_id: s.entity_id, old_state: old, new_state: s } } }));
  };
  wss.on('connection', (ws) => {
    world.sockets.add(ws); ws.on('close', () => world.sockets.delete(ws));
    const send = (o: unknown) => ws.send(JSON.stringify(o));
    send({ type: 'auth_required', ha_version: '2026.1.0' });
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'auth') { world.authCount++; return m.access_token === TOKEN ? send({ type: 'auth_ok', ha_version: '2026.1.0' }) : send({ type: 'auth_invalid' }); }
      const ok = (result: unknown = null) => send({ id: m.id, type: 'result', success: true, result });
      if (m.type === 'subscribe_events') { world.subId = m.id; return ok(); }
      if (m.type === 'get_states') return ok([...states.values()]);
      if (m.type === 'config/area_registry/list') return ok([{ area_id: 'rack', name: 'Rack' }]);
      if (m.type === 'config/entity_registry/list') return ok([{ entity_id: 'switch.rack_pdu', area_id: 'rack' }]);
      if (m.type === 'config/device_registry/list') return ok([]);
      if (m.type === 'ping') return send({ id: m.id, type: 'pong' });
      if (m.type === 'call_service') {
        world.calls.push({ domain: m.domain, service: m.service, entity: m.target?.entity_id, data: m.service_data });
        ok({});
        // Comme le vrai Home Assistant : l'effet de l'action revient par un événement state_changed.
        const cur = states.get(m.target?.entity_id);
        if (cur && m.domain === 'switch' && m.service === 'toggle') push({ ...cur, state: cur.state === 'on' ? 'off' : 'on' });
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    port, world, push,
    drop: () => { for (const ws of world.sockets) ws.terminate(); },
    close: () => { for (const ws of world.sockets) ws.terminate(); wss.close(); server.closeAllConnections?.(); server.close(); },
  };
}

async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill('admin@example.com');
  await page.getByLabel('Mot de passe').fill('e2e-password-1');
  await page.getByRole('button', { name: 'Se connecter' }).click();
}

test('home-assistant : widget temps réel, espace de travail, épinglage, scènes, sécurité, reconnexion, MCP, secrets', async ({ page, request }) => {
  const ha = await fakeHa();
  // Aucune réponse de l'API ne doit jamais contenir le jeton Home Assistant.
  const leaked: string[] = [];
  page.on('response', async (r) => {
    if (!r.url().includes('/api/') || !/json|text/.test(r.headers()['content-type'] ?? '')) return;
    try { if ((await r.text()).includes(TOKEN)) leaked.push(r.url()); } catch { /* corps indisponible (redirection) */ }
  });
  let id = '';
  let headers: Record<string, string> = {};

  try {
    const loginRes = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
    headers = { authorization: `Bearer ${(await loginRes.json()).accessToken as string}` };
    const created = await request.post(`${BACKEND}/api/instances`, {
      headers, data: { moduleId: 'home-assistant', name: 'HA-e2e', config: { instanceName: 'HA-e2e', baseUrl: `http://127.0.0.1:${ha.port}`, accessToken: TOKEN, ignoreSslErrors: true, allowedDomains: 'sensor,binary_sensor,switch,scene,script,camera' } },
    });
    expect(created.status(), await created.text()).toBe(201);
    id = (await created.json()).id as string;
    const api = `${BACKEND}/api/modules/home-assistant/instances/${id}`;

    // Secret : jamais renvoyé par l'API de lecture.
    const stored = await (await request.get(`${BACKEND}/api/instances/${id}`, { headers })).text();
    expect(stored).not.toContain(TOKEN);
    expect(stored).toContain('********');

    // La session WebSocket s'ouvre (zéro polling) : état `live`, entités filtrées (pas de domaine hors liste), pièce de l'entité.
    await expect.poll(async () => (await (await request.get(`${api}/state`, { headers })).json()).connection.state, { timeout: 20_000 }).toBe('live');
    const state = await (await request.get(`${api}/state`, { headers })).json();
    expect(state.connection).toMatchObject({ haVersion: '2026.1.0', entities: 7 });
    expect(state.areas).toEqual(['Rack']);

    // Épingles (widget du bureau) : puissance du rack + PDU.
    const pin = (entityId: string, category: string, label: string) => request.post(`${api}/pins`, { headers, data: { entityId, category, label } });
    expect((await pin('sensor.rack_power', 'rack-power', 'Rack 42U')).status()).toBe(200);
    expect((await pin('switch.rack_pdu', 'quick-actions', 'PDU')).status()).toBe(200);
    expect((await pin('sensor.inconnu', 'energy', '')).status()).toBe(404);

    // Droits : un lecteur ne peut ni piloter ni épingler.
    const viewerLogin = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'viewer@example.com', password: 'e2e-password-1' } });
    const viewer = { authorization: `Bearer ${(await viewerLogin.json()).accessToken as string}` };
    expect((await request.post(`${api}/services/switch/toggle`, { headers: viewer, data: { entityId: 'switch.rack_pdu' } })).status()).toBe(403);
    expect((await request.get(`${api}/state`, { headers: viewer })).status()).toBe(200);

    // ── Bureau : widget ────────────────────────────────────────────────────────────────────
    await login(page);
    await launcherHas(page, 'home-assistant');
    await page.getByRole('button', { name: /Organiser le bureau|Terminer/ }).first().click();
    await page.getByRole('button', { name: 'Ajouter un widget' }).click();
    const d = page.getByRole('dialog').last();
    const moduleLabel = (await d.getByLabel('Module', { exact: true }).locator('option').allTextContents()).find((x) => /Home Assistant/.test(x))!;
    await d.getByLabel('Module', { exact: true }).selectOption({ label: moduleLabel });
    await d.getByLabel('Instance').selectOption({ label: 'HA-e2e' });
    await d.getByRole('button', { name: 'Ajouter au bureau' }).click();
    await page.getByRole('button', { name: 'Terminer' }).click();

    const widget = page.getByTestId('ha-widget');
    await expect(widget.getByTestId('ha-conn')).toContainText('Live');
    await expect(widget.getByTestId('ha-kpi-power')).toContainText(/1[,.]2 kW/);
    await expect(widget.getByTestId('ha-tile').first()).toContainText('Rack 42U'); // l'étiquette d'épingle prime

    // Temps réel de bout en bout : HA → WebSocket backend → bus → Socket.io → widget, sans rechargement.
    ha.push(st('sensor.rack_power', '2.4', { unit_of_measurement: 'kW', device_class: 'power', friendly_name: 'Rack Power' }));
    await expect(widget.getByTestId('ha-kpi-power')).toContainText(/2[,.]4 kW/);

    // Interrupteur : retour d'état immédiat, appel call_service reçu par HA, confirmé par l'événement.
    const sw = widget.getByRole('switch', { name: 'PDU' });
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => ha.world.calls.at(-1)).toMatchObject({ domain: 'switch', service: 'toggle', entity: 'switch.rack_pdu' });
    await expect.poll(() => ha.world.states.get('switch.rack_pdu')?.state).toBe('on');
    await expect(sw).toHaveAttribute('aria-checked', 'true');

    // ── Espace de travail (ouvert depuis le widget) ────────────────────────────────────────
    await widget.getByRole('button', { name: 'Ouvrir Home Assistant' }).click();
    const ws = page.getByTestId('window-workspace').last();
    await expect(ws.getByTestId('ha-version')).toContainText('2026.1.0');
    await expect(ws.getByTestId('ha-conn')).toContainText('Live');
    await expect(ws.getByTestId('ha-count')).toContainText('7 entités synchronisées');
    await expect(ws.getByTestId('ha-total-power')).toContainText(/2[,.]4 kW/);
    await expect(ws.getByTestId('ha-history').first()).toBeVisible();

    // Explorateur : filtre par domaine, attributs, épinglage avec étiquette et catégorie, puis retrait.
    await ws.getByRole('tab', { name: 'Explorateur d\'entités' }).click();
    await ws.getByLabel('Domaine').selectOption('script');
    await expect(ws.getByTestId('ha-row')).toHaveCount(1);
    await ws.getByRole('button', { name: 'Sauvegarde nocturne', exact: true }).click();
    await expect(ws.getByTestId('ha-attrs')).toContainText('Dernier changement');
    await ws.getByRole('button', { name: 'Épingler au widget' }).click();
    const pinDialog = page.getByRole('dialog', { name: /Épingler/ });
    await pinDialog.getByLabel('Étiquette (facultative)').fill('Backup');
    await pinDialog.getByLabel('Catégorie').selectOption('security');
    await pinDialog.getByRole('button', { name: 'Épingler', exact: true }).click();
    await expect(ws.getByRole('button', { name: 'Retirer du widget' })).toBeVisible();
    const pinned = (await (await request.get(`${api}/state`, { headers })).json()).pinned as { entityId: string; label: string; category: string }[];
    expect(pinned.find((p) => p.entityId === 'script.backup')).toMatchObject({ label: 'Backup', category: 'security' });
    await ws.getByRole('button', { name: 'Retirer du widget' }).click();
    await expect(ws.getByRole('button', { name: 'Épingler au widget' })).toBeVisible();
    expect(((await (await request.get(`${api}/state`, { headers })).json()).pinned as { entityId: string }[]).some((p) => p.entityId === 'script.backup')).toBe(false);

    // Recherche globale : saisir bascule vers l'explorateur et interroge le cache serveur.
    await ws.getByLabel('Domaine').selectOption(''); // les filtres se cumulent : on retire celui de domaine
    await ws.getByLabel('Rechercher une entité, une pièce…').fill('rack');
    await expect(ws.getByTestId('ha-row')).toHaveCount(2); // sensor.rack_power + switch.rack_pdu
    await ws.getByLabel('Rechercher une entité, une pièce…').fill('');

    // Scènes & scripts : lancement d'une scène, confirmation avant un script.
    await ws.getByRole('tab', { name: 'Scènes & Scripts' }).click();
    await ws.getByRole('button', { name: 'Lancer Soirée' }).click();
    await expect(ws.getByText('« Soirée » lancé.')).toBeVisible();
    await expect.poll(() => ha.world.calls.some((c) => c.domain === 'scene' && c.service === 'turn_on' && c.entity === 'scene.soiree')).toBe(true);
    await ws.getByRole('button', { name: 'Lancer Sauvegarde nocturne' }).click();
    await page.getByRole('button', { name: 'Annuler' }).click();
    await page.waitForTimeout(300);
    expect(ha.world.calls.some((c) => c.domain === 'script')).toBe(false); // refusé : rien n'est exécuté
    await ws.getByRole('button', { name: 'Lancer Sauvegarde nocturne' }).click();
    await page.getByTestId('confirm-ok').click();
    await expect.poll(() => ha.world.calls.some((c) => c.domain === 'script' && c.service === 'turn_on' && c.entity === 'script.backup')).toBe(true);

    // Caméras & sécurité : alerte de fuite active, vignette servie par le proxy backend (le jeton ne sort jamais).
    await ws.getByRole('tab', { name: 'Caméras & Sécurité' }).click();
    await expect(ws.getByTestId('ha-alert-count')).toContainText('1 alerte active');
    await expect(ws.getByTestId('ha-binary').filter({ hasText: 'Fuite cave' })).toHaveAttribute('data-active', 'true');
    await expect(ws.getByRole('img', { name: 'Porche' })).toHaveAttribute('src', /^data:image\/png;base64,/);
    ha.push(st('binary_sensor.fuite_cave', 'off', { device_class: 'moisture', friendly_name: 'Fuite cave' }));
    await ws.getByRole('button', { name: 'Actualiser' }).click();
    await expect(ws.getByTestId('ha-alert-count')).toContainText('Aucune alerte active');

    // ── Perte puis reprise de la connexion : badge, événements warning, resynchronisation ───
    const authBefore = ha.world.authCount;
    ha.drop();
    await expect(widget.getByTestId('ha-conn')).toContainText('Reconnexion', { timeout: 15_000 });
    await expect(widget.getByTestId('ha-conn')).toContainText('Live', { timeout: 30_000 });
    expect(ha.world.authCount).toBeGreaterThan(authBefore);
    ha.push(st('sensor.rack_power', '3.1', { unit_of_measurement: 'kW', device_class: 'power', friendly_name: 'Rack Power' }));
    await expect(widget.getByTestId('ha-kpi-power')).toContainText(/3[,.]1 kW/); // le flux temps réel est rétabli
    const events = await (await request.get(`${BACKEND}/api/events?moduleId=home-assistant`, { headers })).text();
    expect(events).toContain('home-assistant.connection_lost');
    expect(events).toContain('home-assistant.connection_restored');

    // ── MCP : outils déclarés, synthèse, refus d'un service hors liste blanche, aucun secret ──
    const c = new Client({ name: 'e2e', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${MCP_KEY}` } } }));
    const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('home_assistant_'));
    expect(tools.map((t) => t.name).sort()).toEqual([
      'home_assistant_call_service',
      'home_assistant_check_config',
      'home_assistant_create_backup',
      'home_assistant_get_entity_history',
      'home_assistant_get_summary',
      'home_assistant_install_update',
      'home_assistant_list_automations',
      'home_assistant_list_backups',
      'home_assistant_list_updates',
      'home_assistant_restart',
      'home_assistant_search_entities',
      'home_assistant_set_automation',
      'home_assistant_skip_update',
    ]);
    expect(tools.find((t) => t.name === 'home_assistant_call_service')?.annotations?.destructiveHint).toBe(true);
    const summary = await c.callTool({ name: 'home_assistant_get_summary', arguments: { instanceId: id } });
    const text = JSON.stringify(summary);
    const parsed = JSON.parse((summary.content as { text: string }[])[0].text);
    expect(parsed.power.watts).toBe(3100); // 3,1 kW mesurés par les capteurs épinglés
    expect(parsed.connection).toBe('live');
    const refused = await c.callTool({ name: 'home_assistant_call_service', arguments: { instanceId: id, domain: 'lock', service: 'unlock', entityId: 'lock.porte' } });
    expect(refused.isError).toBe(true);
    const refused2 = await c.callTool({ name: 'home_assistant_call_service', arguments: { instanceId: id, domain: 'switch', service: 'restart', entityId: 'switch.rack_pdu' } });
    expect(refused2.isError).toBe(true);
    expect(JSON.stringify([text, refused, refused2])).not.toContain(TOKEN);
    await c.close();

    // Rien de ce que le navigateur a reçu ne contient le jeton ; ni la page.
    expect(leaked).toEqual([]);
    expect(await page.content()).not.toContain(TOKEN);
  } finally {
    // Nettoyage : ne laisse ni widget sur le bureau partagé, ni instance, ni connexion ouverte.
    try {
      await page.keyboard.press('Escape');
      const edit = page.getByRole('button', { name: /Organiser le bureau|Terminer/ }).first();
      if (await edit.isVisible() && /Organiser/.test((await edit.textContent()) ?? '')) await edit.click();
      const remove = page.getByRole('button', { name: /Retirer le widget/ });
      while (await remove.count()) await remove.first().click();
      const done = page.getByRole('button', { name: 'Terminer' });
      if (await done.count()) await done.first().click();
    } catch { /* page déjà fermée : sans conséquence */ }
    if (id) await request.delete(`${BACKEND}/api/instances/${id}`, { headers }).catch(() => undefined);
    ha.close();
  }
});
