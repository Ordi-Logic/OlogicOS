import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { reduceLive, sessionToolCount } from './useChat';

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
    let s = reduceLive(reduceLive({ steps: [], parts: [], approvals: [], running: false, runId: null, error: null, status: null }, { t: 'reset' }), { t: 'start', runId: 'r1' });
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

describe('pipeline (réducteur + diagramme)', () => {
  const intent = { step: 'intent' as const, status: 'ok' as const, ts: 't', model: 'qwen2.5:7b', durationMs: 320, specialistId: 'network', tools: ['ologicos_list_instances', 'opnsense_get_gateways'], loaded: 2, total: 42, reasoning: 'passerelles', confidence: 0.9 };
  it('remplace une étape existante et conserve les extensions', () => {
    const base = { steps: [], parts: [], approvals: [], running: true, runId: 'r', error: null, status: null };
    let s = reduceLive(base, { t: 'step', step: { ...intent, status: 'running' } });
    s = reduceLive(s, { t: 'step', step: intent });
    s = reduceLive(s, { t: 'step', step: { step: 'extend', status: 'ok', ts: 't', tools: ['a'] } });
    s = reduceLive(s, { t: 'step', step: { step: 'extend', status: 'ok', ts: 't', tools: ['b'] } });
    expect(s.steps.map((x) => `${x.step}:${x.status}`)).toEqual(['intent:ok', 'extend:ok', 'extend:ok']);
  });
  it('affiche les nœuds, les durées et déplie les détails au clic', async () => {
    const { PipelineGraph } = await import('./components/PipelineGraph');
    render(<PipelineGraph query="État des passerelles ?" running={false}
      steps={[intent, { step: 'specialist', status: 'ok', ts: 't', specialistId: 'network' }, { step: 'synthesis', status: 'ok', ts: 't', model: 'qwen3', durationMs: 1400, tokens: { in: 10, out: 20, estimated: true } }]}
      tools={[{ type: 'tool', id: 'c1', name: 'opnsense_get_gateways', moduleId: 'opnsense', args: {}, status: 'ok', durationMs: 90, result: '{"up":2}' }]} />);
    expect(screen.getByRole('button', { name: /Routeur : intention \(320 ms\)/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Spécialiste Réseau & Sécurité/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Synthèse finale \(1\.4 s\)/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Routeur : intention/ }));
    const d = screen.getByTestId('pipeline-details');
    expect(d.textContent).toMatch(/2 \/ 42 outils chargés/); expect(d.textContent).toMatch(/passerelles/); expect(d.textContent).toMatch(/90 %/);
    fireEvent.click(screen.getAllByRole('button', { name: /opnsense_get_gateways/ })[0]!);
    expect(screen.getByTestId('pipeline-details')).toBeTruthy();
  });
  it('un repli est signalé en ambre avec son motif', async () => {
    const { PipelineGraph } = await import('./components/PipelineGraph');
    render(<PipelineGraph query="q" running={false} tools={[]} steps={[{ step: 'intent', status: 'fallback', ts: 't', reason: 'INTENT_TIMEOUT', specialistId: 'general', loaded: 4, total: 42, tools: [] }]} />);
    const node = screen.getByRole('button', { name: /Routeur/ });
    expect(node.getAttribute('data-tone')).toBe('warn');
    fireEvent.click(node);
    expect(screen.getByTestId('pipeline-details').textContent).toMatch(/dépassé son délai/);
  });
  it('aucune couleur hexadécimale dans les composants du module', async () => {
    const srcs = [(await import('./components/PipelineGraph.tsx?raw')).default, (await import('./components/ChatFlow.tsx?raw')).default, (await import('./Settings.tsx?raw')).default];
    for (const src of srcs) expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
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
    const body = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))![1].json;
    expect(body.instanceId).toBe('llm1'); expect(body.config.apiKey).toBeUndefined();
  });
});

describe('Settings : routage', () => {
  it('« même modèle » par défaut ; décocher révèle le modèle dédié, testé avec target=intent', async () => {
    const { default: Settings } = await import('./Settings');
    apiFetch.mockImplementation((url: string) => Promise.resolve(url.endsWith('/specialists') ? { specialists: [{ id: 'general', icon: 'layers', enabled: true, moduleIds: [] }] } : { ok: true, reachable: true, modelFound: true, jsonOutput: true, models: [], warnings: [] }));
    render(<Settings moduleId="ologicos-copilot" onClose={() => {}} instance={{ id: 'llm1', name: 'L', config: { providerType: 'ollama', baseUrl: 'http://10.0.0.5:11434', modelName: 'big' } } as never} />);
    expect(screen.queryByLabelText(/Modèle de routage rapide/)).toBeNull();
    fireEvent.click(screen.getByLabelText(/Utiliser le même modèle/));
    fireEvent.change(screen.getByLabelText(/URL de base du modèle de routage/), { target: { value: 'http://10.0.0.6:11434' } });
    fireEvent.change(screen.getByLabelText(/Modèle de routage rapide/), { target: { value: 'qwen2.5:7b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tester le modèle de routage' }));
    await waitFor(() => expect(screen.getByTestId('intent-test-result').textContent).toMatch(/JSON de routage valide : oui/));
    const call = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))!;
    expect(call[1].json.target).toBe('intent'); expect(call[1].json.config.intentApiKey).toBeUndefined();
    expect(await screen.findByTestId('specialists-settings')).toBeTruthy();
  });
});

describe('prompts rapides', () => {
  it('le widget affiche les prompts de l\'utilisateur et les ouvre dans le Workspace', async () => {
    const { default: Widget } = await import('./Widget');
    apiFetch.mockResolvedValue({ items: [{ label: 'Disques', text: 'État des disques ?' }] });
    render(<Widget mode="single" instanceId="llm1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Disques' }));
    expect(openWorkspace).toHaveBeenCalledWith('ologicos-copilot', expect.objectContaining({ prompt: 'État des disques ?' }));
  });
  it('la fenêtre propose les défauts puis enregistre un prompt personnalisé', async () => {
    const { ChatFlow } = await import('./components/ChatFlow');
    apiFetch.mockResolvedValue({ items: null });
    render(<ChatFlow messages={[]} live={{ parts: [], approvals: [], steps: [] }} showPipeline={false} running={false} error={null} sendError={null} disabled={false} readOnlyMode={false} onSend={() => {}} onStop={() => {}} />);
    expect(screen.getByRole('button', { name: 'Bilan de santé global' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Personnaliser mes prompts' }));
    fireEvent.change(screen.getByLabelText('Nom du prompt 1'), { target: { value: 'VLAN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/prompts', { method: 'PUT', json: { items: expect.arrayContaining([expect.objectContaining({ label: 'VLAN' })]) } }));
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

describe('sessionToolCount', () => {
  const ts = '';
  const intent = { step: 'intent' as const, status: 'ok' as const, ts, tools: ['a', 'b', 'c'] };
  const extend = { step: 'extend' as const, status: 'ok' as const, ts, tools: ['c', 'd'] };
  const saved = [{ role: 'assistant' as const, content: '', parts: [{ type: 'pipeline' as const, steps: [intent, extend] }] }];
  it('compte les outils routés et chargés en cours de route', () => {
    expect(sessionToolCount([], [], 40)).toBe(0);
    expect(sessionToolCount(saved, [], 40)).toBe(4);
    expect(sessionToolCount(saved, [{ step: 'intent', status: 'running', ts }], 40)).toBe(4);
    expect(sessionToolCount(saved, [intent], 40)).toBe(3);
  });
  it('sans routage : tout le catalogue autorisé', () => {
    expect(sessionToolCount([], [{ step: 'synthesis', status: 'running', ts }], 40)).toBe(40);
  });
});
