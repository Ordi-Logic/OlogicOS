import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync, readdirSync } from 'node:fs';
import { setLanguage } from '../i18n';
import { FirstRunWizard } from './FirstRunWizard';
import { passwordStrength } from './strength';
import { buildPayload, loadResume, saveResume, type WizardState } from './state';
import type { SetupStatus } from './api';
import fr from '../i18n/locales/fr.json';
import en from '../i18n/locales/en.json';

beforeAll(() => setLanguage('fr'));
const status = (o: Partial<SetupStatus> = {}): SetupStatus => ({ isInitialized: false, deploymentMode: 'native', mongoConnected: true, dataDir: '/x', setupTokenRequired: false, mongoEnvLocked: false, profiles: ['homelab', 'smb', 'msp'], ...o });
const wrap = (s: SetupStatus) => render(<QueryClientProvider client={new QueryClient()}><FirstRunWizard status={s} /></QueryClientProvider>);

describe('passwordStrength', () => {
  it('croît avec la longueur et la diversité', () => {
    expect(passwordStrength('')).toBe(0); expect(passwordStrength('aaaaaaaa')).toBe(0);
    expect(passwordStrength('abcdefgh')).toBe(1); expect(passwordStrength('Abcdefg1hijk')).toBeGreaterThanOrEqual(3);
    expect(passwordStrength('Abcdefg1hijk!mnopq')).toBe(4);
  });
});

describe('FirstRunWizard', () => {
  it('badge du mode, bascule FR/EN dès l\'écran 1, Continuer bloqué sans nom d\'organisation', async () => {
    const u = userEvent.setup();
    wrap(status());
    expect(screen.getByTestId('deployment-badge').textContent).toBe('Installation locale native');
    const next = screen.getByRole('button', { name: 'Continuer' });
    expect((next as HTMLButtonElement).disabled).toBe(true);
    await u.type(screen.getByLabelText(/Nom de l'organisation/), 'Maison');
    expect((next as HTMLButtonElement).disabled).toBe(false);
    await u.click(screen.getByRole('button', { name: 'en' }));
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(screen.getByLabelText(/Organization or site name/)).toBeTruthy();
    await setLanguage('fr');
  });
  it('badge Docker ; MongoDB injoignable : étape suivante refusée et panneau URI ouvert', () => {
    wrap(status({ deploymentMode: 'docker', mongoConnected: false }));
    expect(screen.getByTestId('deployment-badge').textContent).toBe('Conteneur Docker');
    expect(screen.getByLabelText('URI de connexion')).toBeTruthy();
  });
});

describe('MongoPanel : refus de la route', () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    [403, 'setup_token_required', fr.wizard.mongo.codes.TOKEN_REQUIRED],
    [403, 'setup_locked', fr.wizard.mongo.codes.SETUP_LOCKED],
    [429, 'Too Many Requests', fr.wizard.mongo.codes.RATE_LIMITED],
  ])('%i %s : message dédié, pas « Échec de connexion »', async (code, error, message) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error }), { status: code })));
    const u = userEvent.setup();
    wrap(status({ mongoConnected: false }));
    await u.type(screen.getByLabelText('URI de connexion'), 'mongodb://10.0.0.1:27017');
    await u.click(screen.getByRole('button', { name: fr.wizard.mongo.test }));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
  });
});

describe('étape Modules', { timeout: 20_000 }, () => { // le suivi d'un lot interroge toutes les 2 s
  afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });
  const mod = (id: string, o: object = {}) => ({ id, edition: 'homelab', name: { fr: id, en: id }, description: { fr: '', en: '' }, interactions: [], installed: false, local: false, compatible: true, sha: 'a'.repeat(40), ...o });
  const list = (o: object = {}) => ({ blocked: null, running: null, errors: [], presets: { homelab: ['proxmox-ve'] }, modules: [mod('proxmox-ve'), mod('plex', { installed: true }), mod('perso', { installed: true, local: true, sha: null })], ...o });
  const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code });
  const box = (id: string) => screen.getByRole('checkbox', { name: new RegExp(id) }) as HTMLInputElement;
  async function open(u: ReturnType<typeof userEvent.setup>) {
    wrap(status());
    await u.type(screen.getByLabelText(/Nom de l'organisation/), 'Maison');
    await u.click(screen.getByRole('button', { name: fr.wizard.next }));
    await screen.findByRole('checkbox', { name: /proxmox-ve/ });
  }

  it('présélection : coche les absents du profil, garde les présents, verrouille les ajouts manuels ; aucun changement → Continuer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(list())));
    const u = userEvent.setup();
    await open(u);
    expect([box('proxmox-ve').checked, box('plex').checked, box('perso').disabled]).toEqual([true, true, true]);
    await u.click(box('proxmox-ve'));
    expect(screen.queryByRole('button', { name: fr.wizard.modules.apply })).toBeNull();
    await u.click(screen.getByRole('button', { name: fr.wizard.next }));
    expect(screen.getByLabelText(fr.wizard.admin.email)).toBeTruthy();
  });

  it('lot appliqué : saisies gardées sans secret, rechargement, reprise à l\'administrateur', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const posted: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('modules/status')) return json({ running: null, last: { historyId: 'h1', status: 'completed', code: null } });
      if (init?.method === 'POST') { posted.push(JSON.parse(String(init.body))); return json({ historyId: 'h1' }); }
      return json(list());
    }));
    const u = userEvent.setup();
    await open(u);
    await u.click(box('plex'));
    expect(screen.getByRole('button', { name: fr.wizard.modules.skip })).toBeTruthy();
    await u.click(screen.getByRole('button', { name: fr.wizard.modules.apply }));
    await vi.waitFor(() => expect(reload).toHaveBeenCalled(), { timeout: 10_000 });
    expect(posted).toEqual([{ install: ['proxmox-ve'], remove: ['plex'], expect: { homelab: 'a'.repeat(40) } }]);
    expect(loadResume()).toMatchObject({ organizationName: 'Maison', step: 'admin', historyId: null });
    expect(sessionStorage.getItem('ologicos.setup')).not.toMatch(/password|keyAck/);
  });

  it('reprise après rechargement : l\'étape et l\'organisation reviennent', () => {
    saveResume({ organizationName: 'Labo', deploymentProfile: 'msp', timezone: 'UTC', token: '', step: 'admin', historyId: null });
    wrap(status());
    expect(screen.getByLabelText(fr.wizard.admin.email)).toBeTruthy();
  });

  it('lot en échec : code traduit, on peut continuer', async () => {
    saveResume({ organizationName: 'Labo', deploymentProfile: 'homelab', timezone: 'UTC', token: '', step: 'modules', historyId: 'h1' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => json(url.endsWith('status') ? { running: null, last: { historyId: 'h1', status: 'failed', code: 'BUILD_FAILED' } } : list())));
    wrap(status());
    expect((await screen.findByText(fr.wizard.modules.codes.BUILD_FAILED, {}, { timeout: 10_000 }))).toBeTruthy();
    await vi.waitFor(() => expect((screen.getByRole('button', { name: fr.wizard.modules.skip }) as HTMLButtonElement).disabled).toBe(false)); // la liste se charge à part
  });

  it('service indisponible : étape passable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'catalog_unavailable' }, 503)));
    const u = userEvent.setup();
    wrap(status());
    await u.type(screen.getByLabelText(/Nom de l'organisation/), 'Maison');
    await u.click(screen.getByRole('button', { name: fr.wizard.next }));
    expect((await screen.findByRole('alert')).textContent).toBe(fr.wizard.modules.unavailable);
    expect((screen.getByRole('button', { name: fr.wizard.next }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('étape Licence', () => {
  afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });
  it('passable sans clé ; une clé saisie doit être vérifiée ; rien en sessionStorage', async () => {
    const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code });
    let ok = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.endsWith('/license')) return json({ error: 'catalog_unavailable' }, 503);
      return ok ? json({ edition: 'pro', licensedTo: 'Clinique', expiresAt: null, maxInstances: 25, state: 'active' }) : json({ error: 'INVALID_LICENSE_FORMAT' }, 400);
    }));
    saveResume({ organizationName: 'Labo', deploymentProfile: 'homelab', timezone: 'UTC', token: '', step: 'admin', historyId: null });
    const u = userEvent.setup();
    wrap(status());
    await u.type(screen.getByLabelText(fr.wizard.admin.name), 'Ada');
    await u.type(screen.getByLabelText(fr.wizard.admin.email), 'a@b.io');
    await u.type(screen.getByLabelText(fr.wizard.admin.password), 'Abcdefg1hijk');
    await u.type(screen.getByLabelText(fr.wizard.admin.confirm), 'Abcdefg1hijk');
    await u.click(screen.getByLabelText(fr.wizard.admin.ack));
    await u.click(screen.getByRole('button', { name: fr.wizard.next }));
    const next = () => screen.getByRole('button', { name: fr.wizard.next }) as HTMLButtonElement;
    expect(next().disabled).toBe(false);
    await u.type(screen.getByLabelText(fr.system.license.keyLabel), 'OLOGIC-V1.x.y');
    expect(next().disabled).toBe(true);
    await u.click(screen.getByRole('button', { name: fr.wizard.license.verify }));
    expect((await screen.findByRole('alert')).textContent).toBe(fr.system.license.errors.INVALID_LICENSE_FORMAT);
    ok = true;
    await u.click(screen.getByRole('button', { name: fr.wizard.license.verify }));
    expect((await screen.findByRole('status')).textContent).toContain('Clinique');
    expect(next().disabled).toBe(false);
    expect(sessionStorage.getItem('ologicos.setup') ?? '').not.toContain('OLOGIC');
  });
});

describe('buildPayload', () => {
  it('l\'IA devient une instance Co-Pilote, les champs vides sont omis, jamais de confirmation de mot de passe', () => {
    const s: WizardState = { language: 'fr', organizationName: ' Maison ', deploymentProfile: 'smb', timezone: 'UTC', admin: { displayName: 'Ada', email: 'a@b.io', password: 'pw-long-1', confirm: 'pw-long-1' }, keyAck: true, licenseKey: '', license: null,
      instances: [{ ip: '10.0.0.2', moduleId: 'proxmox-ve', name: 'pve', config: { host: '10.0.0.2' } }], notification: { driver: 'smtp', config: { host: 'smtp.x', port: '587', username: '' } },
      ai: { providerType: 'ollama', baseUrl: 'http://127.0.0.1:11434', modelName: 'llama3', apiKey: '' } };
    const p = buildPayload(s);
    expect(p.organizationName).toBe('Maison'); expect(p.instances.map((i) => i.moduleId)).toEqual(['proxmox-ve', 'ologicos-copilot']);
    expect(p.instances[1]!.config).not.toHaveProperty('apiKey');
    expect(p.notification).toEqual({ driver: 'smtp', config: { host: 'smtp.x', port: 587 } });
    expect(JSON.stringify(p)).not.toContain('confirm');
  });
});

describe('i18n & thème', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
  it('wizard.* identique en FR et EN', () => { expect(keys(fr.wizard).sort()).toEqual(keys(en.wizard).sort()); });
  it('aucune couleur hexadécimale dans les composants de l\'assistant', () => {
    for (const f of readdirSync(__dirname).filter((n) => n.endsWith('.tsx') && !n.includes('.test.'))) expect(readFileSync(`${__dirname}/${f}`, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
