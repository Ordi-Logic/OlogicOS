import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useVoipms';
import { countSegments, toNanp, validNanp } from './useVoipms';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-12-13T10:00:00Z', status: 'ok', balance: { current: 25.5, spentToday: 0.45, callsToday: 2, timeToday: 4, spentTotal: 100 },
  sip: [
    { account: '100000_main', description: 'PBX', protocol: 'SIP', deviceType: '', registered: 'yes', registrations: [{ server: 'montreal1.voip.ms', ip: '84.1.2.3', port: 5060, userAgent: '3CX 20', next: '', transport: '' }] },
    { account: '100000_phone', description: 'Softphone', protocol: 'SIP', deviceType: '', registered: 'no', registrations: [] },
  ],
  dids: [{ did: '4185550199', description: 'Principal', routing: { type: 'account', value: '100000_main' }, voicemail: '101', pop: '1', smsEnabled: true }],
  counts: { sipTotal: 2, sipRegistered: 1, dids: 1, smsDids: 1 },
  recentSms: [{ id: '2', date: '2026-12-13T10:00:00Z', direction: 'in', did: '4185550199', contact: '5145550001', message: 'Panne internet ?', media: [], segments: 1 }],
  recentCalls: [{ uniqueid: 'u1', date: '2026-12-12T15:00:00Z', direction: 'in', callerid: '5145550001', destination: '4185550199', account: '', disposition: 'NO ANSWER', answered: false, seconds: 0, duration: '00:00:00', cost: 0 }],
  unavailable: [], ...over,
});
let snapshot = snap();
const apiFetch = vi.fn();
const open = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  useOpenWorkspace: () => open,
  useWorkspaceHandoff: () => undefined,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'VoIPms-Principal', enabled: true, status: 'ok', config: { lowBalanceThreshold: 10 } }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:voip-ms', fr, true, true);
  i18n.addResourceBundle('en', 'mod:voip-ms', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  snapshot = snap(); apiFetch.mockReset(); open.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot };
    if (url.includes('/conversations')) return { conversations: [{ contact: '5145550001', did: '4185550199', count: 2, last: snapshot.recentSms[0] }] };
    if (url.includes('/messages?contact')) return { messages: snapshot.recentSms };
    if (url.includes('/calls')) return { calls: snapshot.recentCalls };
    if (url.endsWith('/test-connection')) return { ok: false, error: 'ip_not_enabled', ip: '203.0.113.7' };
    if (url.endsWith('/sms/send')) return { did: '4185550199', delivered: 1, segments: 1, results: [{ dst: '4185550100', ok: true, segments: 1 }] };
    return { ok: true };
  });
});

describe('utilitaires SMS', () => {
  it('segments GSM-7 / UCS-2 et numéros nord-américains', () => {
    expect(countSegments('a'.repeat(161)).segments).toBe(2);
    expect(countSegments('😀'.repeat(71))).toMatchObject({ ucs2: true, perSegment: 70, segments: 2 });
    expect(toNanp('+1 (418) 555-0199')).toBe('4185550199');
    expect(validNanp('418 555 0199')).toBe(true); expect(validNanp('123')).toBe(false);
  });
});

describe('Widget', () => {
  it('affiche solde, sous-comptes enregistrés, derniers SMS/appels et ouvre le Workspace', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="single" instanceId="a" />);
    await waitFor(() => expect(screen.getByTestId('voipms-sip').textContent).toContain('1 / 2'));
    expect(screen.getByTestId('voipms-balance').className).toContain('text-hud-ok');
    expect(screen.getByTestId('voipms-widget-sms').textContent).toContain('Panne internet');
    expect(screen.getByTestId('voipms-widget-call').textContent).toContain('Manqué');
    fireEvent.click(screen.getByText('Nouveau SMS'));
    expect(open).toHaveBeenCalledWith('voip-ms', { instanceId: 'a', prompt: 'new-sms' });
  });
  it('solde bas : badge ambre', async () => {
    snapshot = snap({ balance: { current: 4, spentToday: 0, callsToday: 0, timeToday: 0, spentTotal: 0 } });
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="single" instanceId="a" />);
    await waitFor(() => expect(screen.getByTestId('voipms-balance').className).toContain('text-hud-warn'));
  });
});

describe('Workspace', () => {
  it('en-tête, fil de conversation, compteur de segments et envoi', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => expect(screen.getByTestId('voipms-h-sip').textContent).toContain('1/2'));
    expect(screen.getByTestId('voipms-h-dids').textContent).toContain('1');
    fireEvent.click(await screen.findByText('(514) 555-0001'));
    await waitFor(() => expect(screen.getByTestId('voipms-bubbles').textContent).toContain('Panne internet'));
    fireEvent.change(screen.getByLabelText('Votre message…'), { target: { value: 'x'.repeat(170) } });
    expect(screen.getByTestId('voipms-counter').textContent).toContain('2 segment');
    fireEvent.click(screen.getByRole('button', { name: /Envoyer/ }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/sms/send'), expect.objectContaining({ json: expect.objectContaining({ destinations: ['5145550001'], did: '4185550199' }) })));
  });
  it('onglets SIP, DID et appels', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Sous-comptes SIP' }));
    expect((await screen.findAllByTestId('voipms-sip-card')).length).toBe(2);
    expect(screen.getByText('montreal1.voip.ms')).toBeTruthy(); expect(screen.getByText('Hors ligne')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Numéros DID' }));
    expect((await screen.findAllByTestId('voipms-did-row')).length).toBe(1);
    fireEvent.click(screen.getByRole('tab', { name: "Journal d'appels" }));
    expect((await screen.findAllByTestId('voipms-call-row')).length).toBe(1);
  });
});

describe('Settings', () => {
  it("affiche l'IP à autoriser quand VoIP.ms refuse l'adresse du serveur", async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="voip-ms" onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText(/Courriel API/), { target: { value: 'me@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe API/), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    const hint = await screen.findByTestId('voipms-ip-hint');
    expect(hint.textContent).toContain('203.0.113.7');
    const call = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'));
    expect(call?.[1]).toMatchObject({ json: { apiUsername: 'me@example.com', apiPassword: 'secret' } });
  });
});
