import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';

const apiFetch = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useAuthRole: () => true,
  useModuleEvents: () => {},
  useInstances: () => ({ data: [{ id: 'i1', name: 'fw1', enabled: true, status: 'ok' }] }),
  InstancePicker: () => null,
}));

import Workspace from './Workspace';
import Widget from './Widget';

const SRV = '22222222-2222-3333-4444-555555555555';
const CRT = '33333333-2222-3333-4444-555555555555';
const FE = '44444444-2222-3333-4444-555555555555';
let pendingState = false;

const snapshot = (extra: Record<string, unknown> = {}) => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  system: { name: 'fw', version: '24.7', uptimeSec: 100, loadAvg: [], cpuPct: 5, mem: { totalB: 1, usedB: 1, pct: 10 }, disk: null, tempC: null },
  interfaces: [], gateways: [], services: [], wan: null, pf: { states: 1 }, counts: { rules: 1, leases: 1, vpn: 0 },
  capabilities: { haproxy: false, nginx: false, acme: false }, proxy: {}, ...extra,
});
const withPlugins = (acme: Record<string, unknown>, hp: 'running' | 'stopped' | 'error' = 'running') => snapshot({
  capabilities: { haproxy: true, nginx: false, acme: true }, proxy: { haproxy: { status: hp }, acme },
});

let snap: ReturnType<typeof snapshot>;
const posts: { url: string; method?: string; json?: unknown }[] = [];

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:opnsense', fr, true, true);
  i18n.addResourceBundle('en', 'mod:opnsense', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  apiFetch.mockReset(); posts.length = 0; pendingState = false;
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
    if (opts?.method) posts.push({ url, method: opts.method, json: opts.json });
    if (url.endsWith('/latest')) return { snapshot: snap, pendingChanges: false };
    if (url.includes('/history')) return { samples: [] };
    if (url.endsWith('/acme/certificates')) return { certificates: [
      { uuid: CRT, enabled: true, commonName: 'a.example.org', altNames: ['b.example.org'], ca: "Let's Encrypt", challenge: 'DNS-01', status: 'ok', lastUpdate: null, daysLeft: 5, estimated: false },
    ] };
    if (url.endsWith('/haproxy/state') || url.endsWith('/nginx/state')) return { pending: pendingState };
    if (url.endsWith('/haproxy/configtest')) return { valid: true, message: '' };
    if (url.endsWith('/acme/lookups')) return { accounts: [], validations: [], actions: [], certificates: [], dnsProviders: [{ id: 'dns_cf', label: 'Cloudflare', fields: [{ key: 'dns_cf_token', secret: true }, { key: 'dns_cf_email' }] }] };
    if (url.endsWith(`/haproxy/servers/${SRV}`) && !opts?.method) return { uuid: SRV, values: { name: 'web1', address: '10.0.0.5', port: 8080, mode: 'active', weight: 10, enabled: true } };
    if (url.endsWith('/acme/accounts')) return { accounts: [] };
    if (url.endsWith('/acme/automations')) return { automations: [] };
    if (url.endsWith('/haproxy/frontends')) return { frontends: [{ uuid: FE, enabled: true, name: 'fe-public', bind: ['0.0.0.0:443'], mode: 'http', certificates: [], acls: [] }] };
    if (url.endsWith('/haproxy/backends')) return { backends: [] };
    if (url.endsWith('/haproxy/servers')) return { servers: [{ uuid: SRV, enabled: true, name: 'web1', address: '10.0.0.5', port: 8080, weight: 10, mode: 'active', health: null }] };
    if (opts?.method === 'POST' && url.endsWith('/haproxy/publish')) return { created: { server: SRV, backend: SRV, acl: SRV, action: SRV }, applied: true };
    return {};
  });
});

describe('Workspace : onglets conditionnels', () => {
  it('sans plugin : uniquement les 4 onglets de base', async () => {
    snap = snapshot();
    render(<Workspace initialInstanceId="i1" />);
    await screen.findByRole('tab', { name: fr.tabs.overview });
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    expect(screen.queryByRole('tab', { name: fr.tabs.acme })).toBeNull();
    expect(screen.queryByRole('tab', { name: fr.tabs.haproxy })).toBeNull();
    expect(screen.queryByRole('tab', { name: fr.tabs.nginx })).toBeNull();
  });

  it('plugins détectés : seuls les onglets correspondants apparaissent (pas Nginx ici)', async () => {
    snap = withPlugins({ total: 1, ok: 0, expiringSoon: 1, failed: 0, minDaysLeft: 5 });
    render(<Workspace initialInstanceId="i1" />);
    await screen.findByRole('tab', { name: fr.tabs.acme });
    expect(screen.getByRole('tab', { name: fr.tabs.haproxy })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: fr.tabs.nginx })).toBeNull();
    expect(screen.getAllByRole('tab')).toHaveLength(6);
  });

  it("onglet ACME : jours restants, SANs, challenge et renouvellement d'un certificat", async () => {
    snap = withPlugins({ total: 1, ok: 0, expiringSoon: 1, failed: 0, minDaysLeft: 5 });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.acme }));
    const row = await screen.findByTestId('opnsense-row-acme-certificates');
    expect(row).toHaveTextContent('a.example.org');
    expect(row).toHaveTextContent('b.example.org');
    expect(row).toHaveTextContent('DNS-01');
    expect(row).toHaveTextContent('5 jours');
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '5');
    fireEvent.click(screen.getByRole('button', { name: fr.acme.renew }));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith(`/acme/certificates/${CRT}/renew`) && p.method === 'POST')).toBe(true));
  });

  it("onglet HAProxy : barre d'état — « Tester & Appliquer » appelle apply, « Tester la config » appelle configtest", async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    fireEvent.click(await screen.findByRole('button', { name: fr.proxy.configtest }));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith('/haproxy/configtest'))).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: fr.haproxy.testAndApply }));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith('/haproxy/apply'))).toBe(true));
  });

  it('modification en attente : badge affiché', async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    pendingState = true;
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    expect(await screen.findByText(fr.proxy.pending)).toBeInTheDocument();
  });

  it("Real Server : édition (valeurs relues du serveur, port borné) puis PUT", async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    fireEvent.click(await screen.findByRole('button', { name: fr.sub.haproxy.servers }));
    fireEvent.click(await screen.findByRole('button', { name: 'Modifier web1' }));
    const port = (await screen.findByLabelText(fr.fields.port)) as HTMLInputElement;
    expect(port.value).toBe('8080');
    fireEvent.change(port, { target: { value: '70000' } });
    expect(screen.getByRole('button', { name: fr.save })).toBeDisabled(); // port hors plage
    fireEvent.change(port, { target: { value: '9090' } });
    fireEvent.click(screen.getByRole('button', { name: fr.save }));
    await waitFor(() => expect(posts.find((p) => p.method === 'PUT')?.json).toMatchObject({ address: '10.0.0.5', port: 9090, mode: 'active' }));
    expect(posts.find((p) => p.method === 'PUT')?.url).toMatch(new RegExp(`/haproxy/servers/${SRV}$`));
  });

  it('Real Server : création (champs requis), erreur de validation OPNsense affichée sous le champ', async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    const base = apiFetch.getMockImplementation()!;
    const { ApiError } = await import('@ologicos/sdk');
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
      if (opts?.method === 'POST' && url.endsWith('/haproxy/servers') && (opts.json as { address?: string }).address === 'bad.host') throw new ApiError(422, 'VALIDATION', ['address: Adresse invalide']);
      return base(url, opts);
    });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    fireEvent.click(await screen.findByRole('button', { name: fr.sub.haproxy.servers }));
    fireEvent.click(await screen.findByRole('button', { name: fr.crud.add }));
    const save = screen.getByRole('button', { name: fr.save });
    expect(save).toBeDisabled(); // nom et adresse requis
    fireEvent.change(screen.getByLabelText(fr.fields.name), { target: { value: 'web2' } });
    fireEvent.change(screen.getByLabelText(fr.fields.address), { target: { value: 'bad.host' } });
    fireEvent.click(save);
    expect(await screen.findByText('Adresse invalide')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(fr.fields.address), { target: { value: '10.0.0.9' } });
    fireEvent.click(screen.getByRole('button', { name: fr.save }));
    await waitFor(() => expect(posts.filter((p) => p.method === 'POST' && p.url.endsWith('/haproxy/servers')).at(-1)?.json).toMatchObject({ name: 'web2', address: '10.0.0.9', port: 80, mode: 'active', enabled: true }));
  });

  it('Cloner et Supprimer (avec confirmation)', async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    fireEvent.click(await screen.findByRole('button', { name: fr.sub.haproxy.servers }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cloner web1' }));
    await waitFor(() => expect(posts.some((p) => p.method === 'POST' && p.url.endsWith(`/haproxy/servers/${SRV}/clone`))).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Supprimer web1' }));
    expect(posts.some((p) => p.method === 'DELETE')).toBe(false); // pas sans confirmation
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: fr.crud.delete }));
    await waitFor(() => expect(posts.some((p) => p.method === 'DELETE' && p.url.endsWith(`/haproxy/servers/${SRV}`))).toBe(true));
  });

  it('Assistant de publication rapide : aperçu des objets puis POST /haproxy/publish', async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    fireEvent.click(await screen.findByRole('button', { name: fr.wizard.open }));
    const dlg = await screen.findByTestId('opnsense-wizard');
    const publish = within(dlg).getByRole('button', { name: fr.wizard.publish });
    expect(publish).toBeDisabled();
    fireEvent.change(within(dlg).getByLabelText(fr.fields.domain), { target: { value: 'app.example.org' } });
    fireEvent.change(within(dlg).getByLabelText(fr.fields.backendIp), { target: { value: '10.0.0.5' } });
    await waitFor(() => expect(within(dlg).getByLabelText(fr.fields.frontendUuid)).toHaveTextContent('fe-public'));
    fireEvent.change(within(dlg).getByLabelText(fr.fields.frontendUuid), { target: { value: FE } });
    expect(within(dlg).getByTestId('opnsense-wizard-preview')).toHaveTextContent('ologicos-app.example.org');
    fireEvent.click(publish);
    await waitFor(() => expect(posts.find((p) => p.url.endsWith('/haproxy/publish'))?.json).toMatchObject({ domain: 'app.example.org', backendIp: '10.0.0.5', backendPort: 80, frontendUuid: FE, sslEnabled: false }));
    expect(await within(dlg).findByTestId('opnsense-wizard-done')).toHaveTextContent(fr.wizard.done);
  });

  it('configtest refusé : message dédié et sortie exacte de HAProxy, aucune confusion avec un succès', async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    const base = apiFetch.getMockImplementation()!;
    const { ApiError } = await import('@ologicos/sdk');
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url.endsWith('/haproxy/apply')) throw new ApiError(422, 'CONFIGTEST_FAILED', ['[ALERT] parsing [haproxy.cfg:12] : unknown keyword']);
      return base(url, opts);
    });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    fireEvent.click(await screen.findByRole('button', { name: fr.haproxy.testAndApply }));
    expect(await screen.findByTestId('opnsense-haproxy-error')).toHaveTextContent(fr.haproxy.configtestFailed);
    expect(screen.getByTestId('opnsense-haproxy-output')).toHaveTextContent('[ALERT] parsing [haproxy.cfg:12] : unknown keyword');
    expect(screen.queryByText(fr.haproxy.applied)).toBeNull();
  });

  it('onglet Nginx : sous-sections, ajout d\'une Location (WebSocket, taille max)', async () => {
    snap = snapshot({ capabilities: { haproxy: false, nginx: true, acme: false }, proxy: { nginx: { status: 'running' } } });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.nginx }));
    expect(await screen.findByTestId('opnsense-nginx-bar')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: fr.sub.nginx.locations }));
    fireEvent.click(await screen.findByRole('button', { name: fr.crud.add }));
    fireEvent.change(screen.getByLabelText(fr.fields.description), { target: { value: 'nextcloud' } });
    fireEvent.click(screen.getByLabelText(fr.fields.websocket));
    fireEvent.change(screen.getByLabelText(fr.fields.client_max_body_size), { target: { value: '512M' } });
    fireEvent.click(screen.getByRole('button', { name: fr.save }));
    await waitFor(() => expect(posts.filter((p) => p.method === 'POST' && p.url.endsWith('/nginx/locations')).at(-1)?.json).toMatchObject({ description: 'nextcloud', urlpattern: '/', matchtype: 'prefix', websocket: true, client_max_body_size: '512M' }));
  });

  it('ACME : validation DNS-01 — champs du fournisseur choisi, secret en champ mot de passe', async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.acme }));
    fireEvent.click(await screen.findByRole('button', { name: fr.sub.acme.validations }));
    fireEvent.click(await screen.findByRole('button', { name: fr.crud.add }));
    fireEvent.change(screen.getByLabelText(fr.fields.name), { target: { value: 'cf' } });
    await screen.findByRole('option', { name: 'Cloudflare' });
    fireEvent.change(screen.getByLabelText(fr.fields.dns_service), { target: { value: 'dns_cf' } });
    const token = screen.getByLabelText(fr.fields.dns_cf_token) as HTMLInputElement;
    expect(token.type).toBe('password');
    fireEvent.change(token, { target: { value: 'tok123' } });
    fireEvent.click(screen.getByRole('button', { name: fr.save }));
    await waitFor(() => expect(posts.filter((p) => p.method === 'POST' && p.url.endsWith('/acme/validations')).at(-1)?.json).toMatchObject({ name: 'cf', method: 'dns01', dns_service: 'dns_cf', dns_cf_token: 'tok123' }));
  });
});

describe('Widget : ligne de synthèse proxy / SSL', () => {
  it('absente quand aucun plugin n’est détecté', async () => {
    snap = snapshot();
    render(<Widget mode="single" instanceId="i1" />);
    await screen.findByTestId('opnsense-widget');
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.queryByTestId('opnsense-proxy-line')).toBeNull();
  });

  it('HAProxy actif + certificats OK', async () => {
    snap = withPlugins({ total: 8, ok: 8, expiringSoon: 0, failed: 0, minDaysLeft: 60 });
    render(<Widget mode="single" instanceId="i1" />);
    const line = await screen.findByTestId('opnsense-proxy-line');
    expect(line).toHaveTextContent('HAProxy Actif');
    expect(line).toHaveTextContent('8 SSL OK');
    expect(line).not.toHaveTextContent('Nginx');
  });

  it('certificat proche de l’expiration → « Expire dans 5 j »', async () => {
    snap = withPlugins({ total: 8, ok: 7, expiringSoon: 1, failed: 0, minDaysLeft: 5 });
    render(<Widget mode="single" instanceId="i1" />);
    expect(await screen.findByTestId('opnsense-proxy-line')).toHaveTextContent('Expire dans 5 j');
  });

  it('service en erreur et renouvellement en échec', async () => {
    snap = withPlugins({ total: 2, ok: 1, expiringSoon: 0, failed: 1, minDaysLeft: 40 }, 'error');
    render(<Widget mode="single" instanceId="i1" />);
    const line = await screen.findByTestId('opnsense-proxy-line');
    expect(line).toHaveTextContent('HAProxy Erreur');
    expect(line).toHaveTextContent('1 renouvellement en échec');
  });
});

describe('i18n', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v !== null ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
  it('FR et EN exposent exactement les mêmes clés', () => {
    expect(keys(en).sort()).toEqual(keys(fr).sort());
  });

  const frKeys = new Set(keys(fr));
  const has = (k: string) => frKeys.has(k) || frKeys.has(`${k}_one`) || frKeys.has(`${k}_other`);
  it('toute clé t(\'…\') littérale utilisée par l’UI existe en FR (et donc en EN)', () => {
    const files = import.meta.glob('./**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const missing: string[] = [];
    for (const [f, src] of Object.entries(files)) {
      if (f.endsWith('.test.tsx')) continue;
      for (const m of src.matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(m[1]!)) missing.push(`${f}: ${m[1]}`);
    }
    expect(missing).toEqual([]);
  });
  it('aucune couleur hexadécimale en dur dans l’UI du module', () => {
    const files = import.meta.glob('./**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const bad = Object.entries(files).filter(([f, src]) => !f.endsWith('.test.tsx') && /#[0-9a-fA-F]{3,8}\b/.test(src.replace(/aria-controls="opn-panel"/g, ''))).map(([f]) => f);
    expect(bad).toEqual([]);
  });
});

describe('Mises à jour du firmware', () => {
  const fw = (extra: Record<string, unknown>) => ({ state: 'updates', version: '26.7.1', updates: 1, packages: [{ name: 'curl', current: '8.19', next: '8.20', reason: 'upgrade' }], needsReboot: true, lastCheck: null, majorVersion: null, message: null, ...extra });
  const serve = (state: Record<string, unknown>) => {
    const original = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
      if (!opts?.method && url.endsWith('/firmware')) return fw(state);
      if (!opts?.method && url.endsWith('/firmware/progress')) return { busy: false, status: 'done' };
      if (!opts?.method && url.endsWith('/logs')) return [];
      return original(url, opts);
    });
  };
  const open = async () => {
    snap = snapshot();
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.services }));
  };

  it('liste les paquets et ne lance la mise à jour qu’après saisie de UPDATE', async () => {
    serve({});
    await open();
    expect(await screen.findByText('8.20')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: fr.firmware.install }));
    const dialog = screen.getByRole('dialog', { name: fr.firmware.confirmTitle });
    expect(dialog).toHaveTextContent(fr.firmware.confirmReboot);
    const confirm = within(dialog).getByRole('button', { name: fr.firmware.install });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'UPDATE' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(posts).toContainEqual({ url: '/api/modules/opnsense/instances/i1/firmware/update', method: 'POST', json: { confirm: 'UPDATE' } }));
    expect(await screen.findByTestId('opnsense-firmware-phase')).toHaveTextContent(fr.firmware.phase.running);
    expect(screen.getByRole('button', { name: fr.firmware.check })).toBeDisabled();
  });

  it('suivi : une API injoignable est un redémarrage, pas un échec ; terminé au retour du pare-feu', async () => {
    let call = 0;
    serve({});
    const served = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
      if (!opts?.method && url.endsWith('/firmware/progress')) {
        call += 1;
        if (call === 1) return { busy: true, status: 'running' }; // opération déjà en cours à l'ouverture : suivi repris
        if (call === 2) throw new Error('CONNECT');
        return { busy: false, status: 'error' }; // après redémarrage : journal vide
      }
      return served(url, opts);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await open();
      const phase = await screen.findByTestId('opnsense-firmware-phase');
      expect(phase).toHaveTextContent(fr.firmware.phase.running);
      await vi.advanceTimersByTimeAsync(5100);
      await waitFor(() => expect(phase).toHaveTextContent(fr.firmware.phase.rebooting));
      await vi.advanceTimersByTimeAsync(5100);
      await waitFor(() => expect(phase).toHaveTextContent(fr.firmware.phase.done));
      expect(posts).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it.each(['up_to_date', 'unknown', 'major_only', 'error'] as const)('état %s : pas de bouton d’installation', async (state) => {
    serve({ state, updates: 0, packages: [], needsReboot: false });
    await open();
    expect(await screen.findByText(fr.firmware.state[state])).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: fr.firmware.install })).toBeNull();
  });
});

describe('Widget : mises à jour', () => {
  const withFw = (firmware: Record<string, unknown>) => { const s = snapshot(); return { ...s, system: { ...s.system, firmware } }; };
  it.each([
    [{ state: 'updates', updates: 3, needsReboot: false }, '3 mises à jour disponibles'],
    [{ state: 'updates', updates: 1, needsReboot: false }, '1 mise à jour disponible'],
    [{ state: 'major_only', updates: 0, needsReboot: false }, fr.widget.major],
    [{ state: 'up_to_date', updates: 0, needsReboot: false }, fr.firmware.upToDate],
    [{ state: 'unknown', updates: 0, needsReboot: false }, fr.firmware.state.unknown],
  ])('%o', async (firmware, text) => {
    snap = withFw(firmware);
    render(<Widget mode="single" instanceId="i1" />);
    expect(await screen.findByTestId('opnsense-updates-line')).toHaveTextContent(text);
  });
});
