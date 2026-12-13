import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { reduceLive } from './useChat';

const apiFetch = vi.fn();
const openWorkspace = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useOpenWorkspace: () => openWorkspace,
  useAuthRole: () => true,
  useModules: () => ({ data: [{ id: 'proxmox-ve', manifest: { icon: 'server' } }] }),
  useInstances: () => ({ data: [{ id: 'llm1', name: 'Ollama-Local', enabled: true, status: 'unknown', config: { providerType: 'ollama', modelName: 'qwen2.5:14b' } }] }),
}));

const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k.replace(/_(one|other)$/, '')}`]));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:ologicos-copilot', fr, true, true);
  i18n.addResourceBundle('en', 'mod:ologicos-copilot', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => { apiFetch.mockReset(); openWorkspace.mockReset(); apiFetch.mockResolvedValue({ ok: true }); });

describe('locales', () => {
  it('FR et EN ont les mêmes clés', () => expect([...new Set(keys(fr))].sort()).toEqual([...new Set(keys(en))].sort()));
});

describe('flux temps réel (réducteur)', () => {
  it('assemble texte et appels d\'outils dans l\'ordre, puis les résultats et approbations', () => {
    let s = reduceLive(reduceLive({ parts: [], approvals: [], running: false, runId: null, error: null, status: null }, { t: 'reset' }), { t: 'start', runId: 'r1' });
    s = reduceLive(s, { t: 'chunk', text: 'Je ' }); s = reduceLive(s, { t: 'chunk', text: 'vérifie.' });
    s = reduceLive(s, { t: 'exec', part: { type: 'tool', id: 'c1', name: 'ops_restart', moduleId: 'ops', args: {}, status: 'running' } });
    s = reduceLive(s, { t: 'approval', a: { approvalId: 'a1', callId: 'c1', name: 'ops_restart', moduleId: 'ops', destructive: true, args: {}, instanceId: 'i', instanceName: 'Prod', expiresAt: new Date().toISOString() } });
    expect(s.parts).toEqual([{ type: 'text', text: 'Je vérifie.' }, expect.objectContaining({ id: 'c1', status: 'running' })]);
    expect(s.approvals).toHaveLength(1);
    s = reduceLive(s, { t: 'resolved', approvalId: 'a1' });
    s = reduceLive(s, { t: 'result', callId: 'c1', status: 'ok', durationMs: 12, result: '{}' });
    s = reduceLive(s, { t: 'chunk', text: 'Fait.' });
    expect(s.approvals).toHaveLength(0);
    expect(s.parts.map((p) => p.type)).toEqual(['text', 'tool', 'text']);
    expect(s.parts[1]).toMatchObject({ status: 'ok', durationMs: 12 });
    expect(reduceLive(s, { t: 'done', status: 'done' }).running).toBe(false);
  });
});

describe('Widget', () => {
  it('une puce ouvre le Workspace avec le prompt localisé ; la saisie aussi', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="llm1" mode="single" />);
    expect(screen.getByText(/ollama · qwen2.5:14b/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bilan de santé global' }));
    expect(openWorkspace).toHaveBeenCalledWith('ologicos-copilot', expect.objectContaining({ instanceId: 'llm1', prompt: expect.stringContaining('bilan de santé global') }));
    fireEvent.change(screen.getByLabelText('Demander à OlogicOS...'), { target: { value: 'Pourquoi le NAS rame ?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(openWorkspace).toHaveBeenLastCalledWith('ologicos-copilot', expect.objectContaining({ prompt: 'Pourquoi le NAS rame ?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ouvrir le Co-Pilot' }));
    expect(openWorkspace).toHaveBeenLastCalledWith('ologicos-copilot', expect.objectContaining({ prompt: undefined }));
  });
});

describe('ToolCapsule', () => {
  it('affiche statut + durée et déplie paramètres / résultat brut', async () => {
    const { ToolCapsule } = await import('./components/ToolCapsule');
    render(<ToolCapsule part={{ type: 'tool', id: 'c', name: 'proxmox_ve_list_guests', moduleId: 'proxmox-ve', args: { instanceId: 'x', apiToken: '********' }, status: 'ok', durationMs: 120, result: '{"vms":3}' }} />);
    expect(screen.getByText('Succès 120 ms')).toBeTruthy();
    expect(screen.queryByTestId('tool-result')).toBeNull();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getByTestId('tool-result').textContent).toContain('"vms": 3');
    expect(screen.getByText(/\*{8}/)).toBeTruthy();
  });
});

describe('ApprovalCard', () => {
  const approval = { approvalId: 'ap1', callId: 'c', name: 'proxmox_ve_guest_power', moduleId: 'proxmox-ve', destructive: true, args: { vmid: 101, action: 'stop' }, instanceId: 'i1', instanceName: 'PVE-Prod', expiresAt: new Date(Date.now() + 60_000).toISOString() };
  it('détaille instance, action, paramètres ; Exécuter → approve, Annuler → reject', async () => {
    const { ApprovalCard } = await import('./components/ApprovalCard');
    render(<ApprovalCard approval={approval} />);
    expect(screen.getByText('PVE-Prod')).toBeTruthy();
    expect(screen.getByText(/proxmox_ve_guest_power/)).toBeTruthy();
    expect(screen.getByText(/"vmid": 101/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Exécuter l'action" }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/approvals/ap1/approve', { method: 'POST' }));
  });
  it('refus et erreur de décision', async () => {
    const { ApprovalCard } = await import('./components/ApprovalCard');
    apiFetch.mockRejectedValueOnce(new Error('x'));
    render(<ApprovalCard approval={approval} />);
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/approvals/ap1/reject', { method: 'POST' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Décision impossible/);
  });
});

describe('Settings', () => {
  it('teste la connexion LLM et affiche modèle + tool calling ; la clé n\'est jamais pré-remplie', async () => {
    const { default: Settings } = await import('./Settings');
    apiFetch.mockResolvedValue({ ok: false, reachable: true, modelFound: true, toolCalling: false, latencyMs: 50, code: 'TOOLS_UNSUPPORTED', models: [], warnings: [] });
    render(<Settings moduleId="ologicos-copilot" instance={{ id: 'llm1', name: 'Ollama-Local', config: { providerType: 'ollama', baseUrl: 'http://10.0.0.5:11434', modelName: 'gemma', apiKey: '********' } } as never} onClose={() => {}} />);
    expect((screen.getByLabelText(/Clé d'API/) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion LLM' }));
    const res = await screen.findByTestId('llm-test-result');
    await waitFor(() => expect(res.textContent).toMatch(/Appel d'outils \(tool calling\) supporté : non/));
    expect(res.textContent).toMatch(/ne supporte pas l'appel d'outils/);
    const body = apiFetch.mock.calls[0]![1].json;
    expect(body.instanceId).toBe('llm1'); expect(body.config.apiKey).toBeUndefined();
  });
});

describe('Markdown du SDK', () => {
  it('rend les tableaux GFM, ignore le HTML brut et neutralise les liens javascript:', async () => {
    const { Markdown } = await import('@ologicos/sdk');
    const { container } = render(<Markdown>{'| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) [ok](https://example.com)'}</Markdown>);
    expect(container.querySelector('table')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
    const links = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['https://example.com']);
  });
});
