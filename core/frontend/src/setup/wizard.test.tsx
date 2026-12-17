import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync, readdirSync } from 'node:fs';
import { setLanguage } from '../i18n';
import { FirstRunWizard } from './FirstRunWizard';
import { passwordStrength } from './strength';
import { buildPayload, type WizardState } from './state';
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

describe('buildPayload', () => {
  it('l\'IA devient une instance Co-Pilote, les champs vides sont omis, jamais de confirmation de mot de passe', () => {
    const s: WizardState = { language: 'fr', organizationName: ' Maison ', deploymentProfile: 'smb', timezone: 'UTC', admin: { displayName: 'Ada', email: 'a@b.io', password: 'pw-long-1', confirm: 'pw-long-1' }, keyAck: true,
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
