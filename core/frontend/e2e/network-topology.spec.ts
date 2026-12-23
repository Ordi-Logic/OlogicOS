// E2E de network-topology : vrai module + source de faits factice (e2e/fixtures/topology-src/fakesrc). Aucun matériel requis.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openApp, launcherHas } from './helpers';

// Sans le sous-module modules-pro, il n'y a rien à tester.
test.skip(!existsSync(fileURLToPath(new URL('../../../modules-pro/network-topology/module.json', import.meta.url))), 'modules-pro absent');

const AWAY_FLAG = fileURLToPath(new URL('./.topology-modules/fakesrc/away.flag', import.meta.url));

const BACKEND = 'http://127.0.0.1:3102';
const MCP_KEY = 'e2e-mcp-root-key-0123456789-abc';
const node = (page: Page, name: string) => page.locator('[data-testid^="topo-node-"]').filter({ hasText: name });

async function token(request: APIRequestContext) {
  const r = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
  return (await r.json()).accessToken as string;
}

async function seed(request: APIRequestContext) {
  const headers = { authorization: `Bearer ${await token(request)}` };
  const list = await (await request.get(`${BACKEND}/api/instances`, { headers })).json() as { id: string; moduleId: string }[];
  let src = list.find((i) => i.moduleId === 'fakesrc');
  if (!src) {
    const c = await request.post(`${BACKEND}/api/instances`, { headers, data: { moduleId: 'fakesrc', name: 'src-e2e', config: {} } });
    expect(c.status(), await c.text()).toBe(201);
    src = await c.json();
  }
  const topo = list.find((i) => i.moduleId === 'network-topology') ?? (await (await request.post(`${BACKEND}/api/instances`, { headers, data: { moduleId: 'network-topology', name: 'topologie', config: {} } })).json());
  return { headers, src: src!, topo: topo as { id: string } };
}

async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill('admin@example.com');
  await page.getByLabel('Mot de passe').fill('e2e-password-1');
  await page.getByRole('button', { name: 'Se connecter' }).click();
}

test.describe.configure({ mode: 'serial' });

test('carte : nœuds corrélés, calques, liens PoE/10G, filtre VLAN', async ({ page, request }) => {
  const { headers } = await seed(request);
  expect((await request.post(`${BACKEND}/api/modules/network-topology/rebuild`, { headers })).status()).toBe(200);
  await login(page);
  await launcherHas(page, 'network-topology');
  await openApp(page, 'network-topology');
  const ws = page.getByTestId('window-workspace').last();
  await expect(ws.getByTestId('topo-workspace')).toBeVisible();

  // Calques par défaut : infrastructure visible ; VM et clients/hôtes découverts masqués.
  for (const n of ['fw-e2e', 'core-sw', 'ap-e2e', 'pve-e2e', 'nas-e2e']) await expect(node(page, n)).toBeVisible();
  await expect(node(page, 'vm-e2e')).toHaveCount(0);
  await expect(node(page, 'phone-e2e')).toHaveCount(0);

  // Étiquettes de ports et éclair PoE sur le lien switch ↔ borne ; particules animées sur le lien 10G chargé.
  await expect(ws.getByTestId('topo-edge-label').filter({ hasText: 'Gi1/0/12' })).toContainText('⚡9.5W');
  await expect(ws.getByTestId('topo-particle').first()).toBeAttached();

  // Calque VM/LXC et clients Wi-Fi à la demande.
  await ws.getByTestId('topo-toggle-virtual').check();
  await expect(node(page, 'vm-e2e')).toBeVisible();
  await ws.getByTestId('topo-toggle-wifi').check();
  await ws.getByTestId('topo-toggle-discovered').check();
  await expect(node(page, 'phone-e2e')).toBeVisible();

  // Filtre VLAN 20 : seuls fw / switch / hyperviseur restent pleinement visibles.
  await ws.getByTestId('topo-vlan').selectOption('20');
  await expect(node(page, 'nas-e2e')).toHaveClass(/opacity-30/);
  await expect(node(page, 'ap-e2e')).toHaveClass(/opacity-30/);
  await expect(node(page, 'pve-e2e')).not.toHaveClass(/opacity-30/);
  await expect(node(page, 'core-sw')).not.toHaveClass(/opacity-30/);
  await ws.getByTestId('topo-vlan').selectOption('');
  await expect(node(page, 'nas-e2e')).not.toHaveClass(/opacity-30/);
});

test('recherche, inspecteur et navigation vers le module source', async ({ page, request }) => {
  const { src } = await seed(request);
  await login(page);
  await openApp(page, 'network-topology');
  const ws = page.getByTestId('window-workspace').last();
  await expect(node(page, 'nas-e2e')).toBeVisible();

  await ws.getByTestId('topo-search').fill('nope-inconnu');
  await ws.getByTestId('topo-search').press('Enter');
  await expect(ws.getByText('Introuvable')).toBeVisible();

  await ws.getByTestId('topo-search').fill('10.0.0.9');
  await ws.getByTestId('topo-search').press('Enter');
  const insp = ws.getByTestId('topo-inspector');
  await expect(insp.getByRole('heading', { name: 'nas-e2e' })).toBeVisible();
  await expect(insp).toContainText('10.0.0.9');
  await expect(insp).toContainText('aa:00:00:00:00:09');

  // « Ouvrir dans le module » : lance le Workspace du module source ciblé sur son instance.
  await insp.getByRole('button', { name: /Ouvrir dans/ }).click();
  await expect(page.getByTestId('fake-workspace')).toContainText(`fakesrc:${src.id}`);
});

test('disposition personnalisée : glisser-déposer persisté côté serveur (compare-and-set)', async ({ page, request }) => {
  const { headers } = await seed(request);
  await login(page);
  await openApp(page, 'network-topology');
  const ws = page.getByTestId('window-workspace').last();
  const sw = node(page, 'core-sw');
  await expect(sw).toBeVisible();
  const before = await (await request.get(`${BACKEND}/api/modules/network-topology/layout`, { headers })).json();

  const box = (await sw.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 60, { steps: 8 });
  await page.mouse.up();

  await expect.poll(async () => (await (await request.get(`${BACKEND}/api/modules/network-topology/layout`, { headers })).json()).rev).toBeGreaterThan(before.rev);
  const after = await (await request.get(`${BACKEND}/api/modules/network-topology/layout`, { headers })).json();
  expect(after.layoutMode).toBe('custom');
  expect(Object.keys(after.positions)).toContain('mac:aa:00:00:00:00:02');
  await expect(ws.getByTestId('topo-layout')).toHaveValue('custom');

  // Une écriture avec une révision périmée est refusée (409) : le serveur reste juge.
  const stale = await request.put(`${BACKEND}/api/modules/network-topology/layout`, { headers, data: { ...after, rev: before.rev } });
  expect(stale.status()).toBe(409);
});

test('MCP : résumé, chemin jusqu’à la passerelle, voisins (lecture seule, sans secret)', async ({ request }) => {
  const { topo } = await seed(request);
  const c = new Client({ name: 'e2e', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${MCP_KEY}` } } }));
  const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('network_topology_')).sort();
  expect(names).toEqual(['network_topology_get_dependencies', 'network_topology_get_node_neighbors', 'network_topology_get_summary', 'network_topology_trace_path']);
  const call = async (name: string, args: object) => JSON.parse(((await c.callTool({ name, arguments: { instanceId: topo.id, ...args } })).content as { text: string }[])[0].text);

  const sum = await call('network_topology_get_summary', {});
  expect(sum.roles.gateway).toBe(1); expect(sum.poeTotalW).toBe(9.5); expect(sum.links.total).toBeGreaterThanOrEqual(5);
  const path = await call('network_topology_trace_path', { from: 'vm-e2e' });
  expect(path.hops.map((h: { name: string }) => h.name)).toEqual(['vm-e2e', 'pve-e2e', 'core-sw', 'fw-e2e']);
  const sw = path.hops[2]; expect(sw.outPort?.toLowerCase()).toBe('gi1/0/1');
  const nb = await call('network_topology_get_node_neighbors', { node: 'core-sw' });
  expect(nb.neighbors.map((n: { name: string }) => n.name).sort()).toEqual(['ap-e2e', 'fw-e2e', 'nas-e2e', 'pve-e2e']);
  const err = await c.callTool({ name: 'network_topology_trace_path', arguments: { instanceId: topo.id, from: 'zzz' } });
  expect(err.isError).toBe(true);
  await c.close();
});

test('filtre « infrastructure uniquement » : masque clients/VM, grise les calques, persiste au rechargement', async ({ page, request }) => {
  const { headers } = await seed(request);
  expect((await request.post(`${BACKEND}/api/modules/network-topology/rebuild`, { headers })).status()).toBe(200);
  await login(page);
  await openApp(page, 'network-topology');
  let ws = page.getByTestId('window-workspace').last();
  await ws.getByTestId('topo-toggle-virtual').check();
  await ws.getByTestId('topo-toggle-wifi').check();
  await ws.getByTestId('topo-toggle-discovered').check();
  await expect(node(page, 'phone-e2e')).toBeVisible();
  await expect(node(page, 'vm-e2e')).toBeVisible();

  await ws.getByTestId('topo-toggle-infra').check();
  await expect(node(page, 'phone-e2e')).toHaveCount(0);
  await expect(node(page, 'vm-e2e')).toHaveCount(0);
  for (const n of ['fw-e2e', 'core-sw', 'ap-e2e', 'pve-e2e', 'nas-e2e']) await expect(node(page, n)).toBeVisible();
  await expect(ws.getByTestId('topo-toggle-virtual')).toBeDisabled();
  await expect(ws.getByTestId('topo-toggle-discovered')).toBeDisabled();

  // Préférence conservée par l'appareil (localStorage) après rechargement.
  await page.reload();
  const email = page.getByLabel('Adresse e-mail');
  await expect(email.or(page.getByTestId('dock-launcher'))).toBeVisible();
  if (await email.isVisible()) await login(page); // session perdue au rechargement : reconnexion
  await openApp(page, 'network-topology');
  ws = page.getByTestId('window-workspace').last();
  await expect(ws.getByTestId('topo-toggle-infra')).toBeChecked();
  await expect(node(page, 'core-sw')).toBeVisible();
  await ws.getByTestId('topo-toggle-infra').uncheck();
  await expect(ws.getByTestId('topo-toggle-discovered')).toBeEnabled();
});

test('appareil disparu : affiché hors ligne (sans alerte), masquable via « Masquer les appareils hors ligne »', async ({ page, request }) => {
  const { headers } = await seed(request);
  const rebuild = async () => expect((await request.post(`${BACKEND}/api/modules/network-topology/rebuild`, { headers })).status()).toBe(200);
  await rm(AWAY_FLAG, { force: true });
  await rebuild(); // le téléphone est vu au moins une fois
  const before = await (await request.get(`${BACKEND}/api/modules/network-topology/graph`, { headers })).json();
  const eventsBefore = await request.get(`${BACKEND}/api/events?limit=200`, { headers });
  try {
    await writeFile(AWAY_FLAG, 'away');
    expect(existsSync(AWAY_FLAG)).toBe(true);
    await rebuild();

    const g = await (await request.get(`${BACKEND}/api/modules/network-topology/graph?hideWifi=false`, { headers })).json();
    const ghost = g.nodes.find((n: { name: string }) => n.name === 'phone-e2e');
    expect(ghost?.status).toBe('offline');
    expect(g.summary.offline).toBeGreaterThanOrEqual(1);
    expect(g.summary.nodes).toBeLessThan(before.summary.nodes + 1);
    // Aucune alerte de disparition n'est émise sur le bus.
    if (eventsBefore.ok()) {
      const after = JSON.stringify(await (await request.get(`${BACKEND}/api/events?limit=200`, { headers })).json());
      expect(after).not.toMatch(/network-topology\.(node-lost|node-appeared|link-down|anomaly)/);
    }

    await login(page);
    await openApp(page, 'network-topology');
    const ws = page.getByTestId('window-workspace').last();
    await ws.getByTestId('topo-toggle-wifi').check();
    await ws.getByTestId('topo-toggle-discovered').check();
    await expect(node(page, 'phone-e2e')).toBeVisible();
    await expect(node(page, 'phone-e2e')).toHaveAttribute('data-status', 'offline');
    await expect(node(page, 'phone-e2e')).toHaveClass(/opacity-50/);

    await ws.getByTestId('topo-toggle-hide-offline').check();
    await expect(node(page, 'phone-e2e')).toHaveCount(0);
    await expect(node(page, 'ap-e2e')).toBeVisible();
    await ws.getByTestId('topo-toggle-hide-offline').uncheck();
    await expect(node(page, 'phone-e2e')).toBeVisible();
  } finally {
    await rm(AWAY_FLAG, { force: true });
    await rebuild();
  }
});
