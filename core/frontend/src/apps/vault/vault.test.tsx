import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLanguage } from '../../i18n';
import { ApiError } from '../../auth/session';
import { Modal } from '../../components/ui';
import { SchemaForm } from '../../components/SchemaForm';
import { CredentialSlotsContext } from '../../components/credentials/useVaultBindings';
import InstancesApp from '../InstancesApp';
import VaultWindow from './VaultWindow';
import type { Credential } from './api';
import { parseOtpauth } from './otpauth';
import type { Instance, Manifest } from '../../types';

const apiFetch = vi.fn();
let role = 'admin';
vi.mock('../../auth/session', async (orig) => ({
  ...(await orig<object>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useAuth: (sel: (s: { user: { role: string } }) => unknown) => sel({ user: { role } }),
}));
vi.mock('../../registry', () => ({ getModuleUi: () => undefined }));

const cred = (over: Partial<Credential>): Credential => ({
  id: 'c1', label: 'Admin Cisco', folder: 'Réseau', type: 'username_password', usernamePreview: 'netadmin', description: '', tags: [],
  expiresAt: null, rotationReminderDays: null, accessControl: { allowedRoles: ['admin'], allowBlindUseForOperators: true, allowedTargets: [] },
  createdBy: 'u', createdAt: '', updatedAt: '', lastUsedAt: null,
  canReveal: true, canUse: true, canEdit: true, canManageAccess: true, usageCount: 0, ...over,
});
let creds: Credential[];
let reveal: (body: { totpCode?: string }) => unknown;

beforeAll(() => setLanguage('fr'));
beforeEach(() => {
  role = 'admin';
  creds = [cred({ usageCount: 2 }), cred({ id: 'c2', label: 'Jeton Proxmox', folder: 'Infrastructure', type: 'api_token', usernamePreview: null, expiresAt: '2000-01-01T00:00:00Z' })];
  reveal = () => ({ type: 'username_password', secretPayload: { username: 'netadmin', password: 'sentinelle-42' } });
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (p: string, opts?: { json?: { totpCode?: string } }) => {
    if (p === '/api/vault/credentials') return creds;
    if (p.endsWith('/reveal')) return reveal(opts!.json!);
    if (p.endsWith('/usage')) return [{ instanceId: 'i1', moduleId: 'network-devices', name: 'sw-core', enabled: true }, { instanceId: 'i2', moduleId: 'network-devices', name: 'sw-lab', enabled: false }];
    return [];
  });
});

const withQuery = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('VaultWindow', () => {
  it('liste les entrées, filtre par dossier et par expiration', async () => {
    withQuery(<VaultWindow />);
    expect(await screen.findAllByTestId('vault-card')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: /^Réseau/ }));
    expect(screen.getAllByTestId('vault-card')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /Expirant bientôt/ }));
    expect(screen.getByTestId('vault-card')).toHaveTextContent('Jeton Proxmox');
    expect(screen.getByTestId('vault-card')).toHaveTextContent(/Expiré le/);
  });

  it('badge d\'utilisation : liste des instances liées', async () => {
    withQuery(<VaultWindow />);
    await userEvent.click(await screen.findByRole('button', { name: 'Utilisé par 2 instances' }));
    expect(await screen.findByText('sw-core')).toBeInTheDocument();
    expect(screen.getByText('(désactivée)')).toBeInTheDocument();
  });

  it('suppression bloquée tant que l\'entrée est utilisée', async () => {
    withQuery(<VaultWindow />);
    await userEvent.click(await screen.findByRole('button', { name: 'Supprimer Admin Cisco' }));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer' })).toBeDisabled();
  });

  it('Blind-Use : ni révélation, ni édition', async () => {
    role = 'operator';
    creds = [cred({ canReveal: false, canEdit: false, canManageAccess: false })];
    withQuery(<VaultWindow />);
    const card = await screen.findByTestId('vault-card');
    expect(within(card).getByText('Utilisation seule (Blind-Use)')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Révéler / Copier' })).toBeDisabled();
    expect(within(card).queryByRole('button', { name: 'Rotation / Modifier' })).toBeNull();
    expect(screen.queryByText("Journal d'audit")).toBeNull();
  });

  it('viewer : son coffre personnel, sans journal, ni partage, ni types techniques', async () => {
    role = 'viewer';
    withQuery(<VaultWindow />);
    await userEvent.click(await screen.findByRole('button', { name: /Nouvel identifiant/ }));
    expect(screen.queryByText("Journal d'audit")).toBeNull();
    const types = [...screen.getByLabelText('Type').querySelectorAll('option')].map((o) => o.value);
    expect(types).toEqual(['username_password', 'totp', 'secure_note']);
    expect(screen.getByLabelText('Adresses Web')).toBeInTheDocument();
    expect(screen.queryByText(/Partagé/)).toBeNull();
  });

  it('rien n\'est demandé avant le clic sur « Révéler », et la valeur disparaît à la fermeture', async () => {
    withQuery(<VaultWindow />);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Révéler / Copier' }))[0]!);
    expect(apiFetch.mock.calls.some(([p]) => String(p).endsWith('/reveal'))).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Révéler' }));
    expect(await screen.findByText('sentinelle-42')).toBeInTheDocument();
    await userEvent.click(within(screen.getByTestId('vault-reveal')).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByText('sentinelle-42')).toBeNull();
  });

  it('demande le code 2FA quand le serveur l\'exige', async () => {
    reveal = (body) => {
      if (body.totpCode !== '123456') throw new ApiError(403, 'x', [], {}, 'VAULT_TOTP_REQUIRED');
      return { type: 'username_password', secretPayload: { password: 'apres-2fa' } };
    };
    withQuery(<VaultWindow />);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Révéler / Copier' }))[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Révéler' }));
    await userEvent.type(await screen.findByLabelText('Code de double authentification'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Révéler' }));
    expect(await screen.findByText('apres-2fa')).toBeInTheDocument();
  });
});

describe('Modal', () => {
  it('Échap ne ferme que la modale du dessus', async () => {
    const outer = vi.fn(); const inner = vi.fn();
    render(<><Modal title="a" onClose={outer}><span /></Modal><Modal title="b" onClose={inner}><span /></Modal></>);
    await userEvent.keyboard('{Escape}');
    expect(inner).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();
  });
});

const manifest: Manifest = {
  id: 'alpha', version: '1.0.0', name: 'Alpha',
  instanceConfig: {
    schema: [{ key: 'host', type: 'string', required: true }, { key: 'username', type: 'string', required: true }, { key: 'password', type: 'secret', required: true }],
    credentialSlots: [{ id: 'auth', label: { fr: 'Connexion', en: 'Login' }, accepts: [{ type: 'username_password', map: { username: 'username', password: 'password' } }] }],
  },
};
const slots = manifest.instanceConfig.credentialSlots!;
const instance = (vaultBindings?: Record<string, string>): Instance => ({ id: 'i1', moduleId: 'alpha', name: 'srv', enabled: true, config: { host: 'h', username: 'old' }, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '', vaultBindings });

describe('SchemaForm + coffre-fort', () => {
  const form = (inst: Instance | null, onSubmit = vi.fn(), ctx = slots) => {
    render(<CredentialSlotsContext.Provider value={ctx}><SchemaForm moduleId="alpha" manifest={manifest} instance={inst} defaults={inst ? undefined : { name: 'n', config: { host: 'h' } }} onSubmit={onSubmit} onCancel={() => {}} /></CredentialSlotsContext.Provider>);
    return onSubmit;
  };

  it('sans contexte (premier démarrage) : aucun sélecteur, aucun appel', () => {
    form(null, vi.fn(), []);
    expect(screen.queryByTestId('credential-slot-auth')).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('choisir une entrée masque les champs couverts et envoie son id', async () => {
    const onSubmit = form(null);
    await userEvent.click(screen.getByLabelText('Depuis le Coffre-Fort OlogicOS'));
    expect(screen.queryByLabelText('username *')).toBeNull();
    expect(screen.queryByLabelText('password *')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    await screen.findByRole('option', { name: /Admin Cisco/ });
    expect(screen.queryByRole('option', { name: /Jeton Proxmox/ })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Identifiant du coffre pour Connexion'), 'c1');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ config: { host: 'h' }, vaultBindings: { auth: 'c1' } }));
  });

  it('liaison existante non touchée : rien n\'est envoyé ; « Reconfirmer » la renvoie', async () => {
    const onSubmit = form(instance({ auth: 'c1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('vaultBindings');
    await userEvent.click(screen.getByRole('button', { name: 'Reconfirmer' }));
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(onSubmit.mock.calls[1]![0].vaultBindings).toEqual({ auth: 'c1' });
  });

  it('repasser en local envoie null', async () => {
    const onSubmit = form(instance({ auth: 'c1' }));
    await userEvent.click(screen.getByLabelText('Identifiant local'));
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(onSubmit.mock.calls[0]![0].vaultBindings).toEqual({ auth: null });
  });
});

describe('InstancesApp — opérateur', () => {
  it('ne peut que changer la liaison au coffre', async () => {
    role = 'operator';
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (p: string, o?: unknown) => {
      if (p === '/api/modules') return [{ id: 'alpha', status: 'loaded', error: null, version: '1.0.0', manifest }];
      if (p.startsWith('/api/instances?') || p === '/api/instances') return [instance()];
      return base(p, o);
    });
    withQuery(<InstancesApp initialModuleId="alpha" />);
    expect(screen.queryByRole('button', { name: /Modifier srv/ })).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Identifiants de srv' }));
    expect(screen.queryByLabelText('Identifiant local')).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Créer dans le coffre' })).toBeNull();
    await screen.findByRole('option', { name: /Admin Cisco/ });
    await userEvent.selectOptions(screen.getByLabelText('Identifiant du coffre pour Connexion'), 'c1');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/instances/i1/vault-bindings', { method: 'PUT', json: { vaultBindings: { auth: 'c1' } } }));
  });
});

const LINK = 'otpauth://totp/GitHub:me%40t?secret=gezd%20gnbv%20gy3t%20qojq&issuer=GitHub&digits=8';

describe('TOTP', () => {
  it('analyse un lien otpauth et refuse HOTP, migration et clé invalide', () => {
    expect(parseOtpauth(LINK)).toEqual({ ok: true, fields: { totpSecret: 'GEZDGNBVGY3TQOJQ', totpAlgorithm: 'SHA1', totpDigits: '8', totpPeriod: '30', account: 'me@t', issuer: 'GitHub' } });
    expect(parseOtpauth('otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQ&counter=1')).toEqual({ ok: false, error: 'hotp' });
    expect(parseOtpauth('otpauth-migration://offline?data=abc')).toEqual({ ok: false, error: 'migration' });
    expect(parseOtpauth('otpauth://totp/x?secret=court')).toEqual({ ok: false, error: 'invalid' });
  });

  it('crée une entrée TOTP à partir d\'un lien', async () => {
    withQuery(<VaultWindow />);
    await userEvent.click(await screen.findByRole('button', { name: /Nouvel identifiant/ }));
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'totp');
    await userEvent.type(screen.getByLabelText('Lien otpauth://'), LINK);
    await userEvent.click(screen.getByRole('button', { name: 'Importer' }));
    expect(screen.getByLabelText('Nom *')).toHaveValue('GitHub - me@t');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/vault/credentials', expect.objectContaining({ method: 'POST' })));
    const body = apiFetch.mock.calls.find((c) => c[1]?.method === 'POST')![1].json;
    expect(body).toMatchObject({ type: 'totp', secretPayload: { totpSecret: 'GEZDGNBVGY3TQOJQ', totpDigits: '8', account: 'me@t', issuer: 'GitHub' } });
  });

  it('affiche le code courant en Blind-Use', async () => {
    creds = [cred({ type: 'totp', hasTotp: true, canReveal: false, canEdit: false })];
    apiFetch.mockImplementation(async (p: string) => (p.endsWith('/totp') ? { code: '123456', period: 30, remaining: 20 } : creds));
    withQuery(<VaultWindow />);
    await userEvent.click(await screen.findByRole('button', { name: 'Code TOTP' }));
    expect(await screen.findByTestId('vault-totp-code')).toHaveTextContent('123456');
  });
});
