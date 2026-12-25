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
  it('affiche la taille estimée de la réponse, en direct comme en relecture', async () => {
    const { ToolCapsule } = await import('./components/ToolCapsule');
    const part = { type: 'tool' as const, id: 'c', name: 'x_list', moduleId: null, args: {}, status: 'running' as const };
    const s = reduceLive({ steps: [], parts: [part], approvals: [], running: true, runId: 'r', error: null, status: null }, { t: 'result', callId: 'c', status: 'ok', durationMs: 5, result: '{}', tokens: 840 });
    const { unmount } = render(<ToolCapsule part={s.parts[0] as typeof part & { tokens: number }} />);
    expect(screen.getByTestId('tool-tokens').textContent).toContain('840');
    unmount();
    render(<ToolCapsule part={{ ...part, status: 'ok' }} />); // ancienne conversation : taille inconnue
    expect(screen.queryByTestId('tool-tokens')).toBeNull();
  });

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
  it('affiche le nom des instances à la place de leur identifiant dans les arguments', async () => {
    const { ApprovalCard } = await import('./components/ApprovalCard');
    const { container } = render(<ApprovalCard approval={{ approvalId: 'ap0', callId: 'c', name: 'docker_restart', moduleId: 'docker-manager', destructive: true, args: { instanceIds: ['i1', 'i2'] }, instanceId: null, instanceName: 'Docker-A, Docker-B', instanceNames: { i1: 'Docker-A', i2: 'Docker-B' }, expiresAt: new Date(Date.now() + 60_000).toISOString() }} />);
    const shown = container.querySelector('pre')?.textContent ?? '';
    expect(shown).toContain('"Docker-B"');
    expect(shown).not.toContain('"i1"');
  });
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

describe('Settings : le routeur et les spécialistes ne sont plus des paramètres système', () => {
  it('seuls le cheminement et le workflow par défaut restent ; renvoi vers l\'éditeur de workflow', async () => {
    const { default: Settings } = await import('./Settings');
    apiFetch.mockResolvedValue({ workflows: [] });
    render(<Settings moduleId="ologicos-copilot" onClose={() => {}} instance={{ id: 'llm1', name: 'L', config: { providerType: 'ollama', baseUrl: 'http://10.0.0.5:11434', modelName: 'big' } } as never} />);
    expect(screen.getByTestId('pipeline-settings')).toBeTruthy();
    expect(screen.queryByTestId('specialists-settings')).toBeNull();
    expect(screen.queryByLabelText(/Utiliser le même modèle/)).toBeNull();
    expect(screen.queryByLabelText(/Modèle de routage rapide/)).toBeNull();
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

describe('autorisations de session', () => {
  const base = { approvalId: 'ap2', callId: 'c', name: 'docker_restart', moduleId: 'docker-manager', destructive: true, args: {}, instanceId: 'i1', instanceName: 'Docker-A', expiresAt: new Date(Date.now() + 60_000).toISOString(), grantable: true };
  it.each([['Autoriser (cette instance)', 'instance'], ['Autoriser (toutes les instances)', 'all']])('%s → grant %s', async (label, grant) => {
    const { ApprovalCard } = await import('./components/ApprovalCard');
    render(<ApprovalCard approval={base} />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/approvals/ap2/approve', { method: 'POST', json: { grant } }));
  });
  it('un seul bouton sans instance, aucun si non éligible', async () => {
    const { ApprovalCard } = await import('./components/ApprovalCard');
    const { unmount } = render(<ApprovalCard approval={{ ...base, instanceId: null, instanceName: null }} />);
    expect(screen.getByRole('button', { name: 'Autoriser pour la session' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Autoriser (cette instance)' })).toBeNull();
    unmount();
    render(<ApprovalCard approval={{ ...base, grantable: false }} />);
    expect(screen.queryByRole('button', { name: /^Autoriser/ })).toBeNull();
  });
  it('la capsule signale une exécution autorisée par la session', async () => {
    const { ToolCapsule } = await import('./components/ToolCapsule');
    render(<ToolCapsule part={{ type: 'tool', id: 'c', name: 'docker_restart', moduleId: 'docker-manager', args: {}, status: 'ok', durationMs: 5, approval: { decision: 'granted', by: 'u', at: '' } }} />);
    expect(screen.getByTestId('tool-granted').textContent).toBe('autorisé pour la session');
  });
  it('le bandeau liste les outils et révoque', async () => {
    const { SessionBar } = await import('./components/SessionBar');
    const onChanged = vi.fn();
    render(<SessionBar conversationId="c1" onChanged={onChanged} meta={{ tasks: [], followups: [], grants: [{ tool: 'docker_restart', instances: '*', expiresAt: '' }] }} />);
    expect(screen.getByTestId('grants-banner').textContent).toMatch(/1 outil autorisé pour cette session/);
    fireEvent.click(screen.getByRole('button', { name: 'Révoquer' }));
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/conversations/c1/grants', { method: 'DELETE' });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });
});

describe('QuestionCard', () => {
  const question = { questionId: 'q1', callId: 'c', title: 'Déploiement', expiresAt: '', fields: [
    { id: 'env', label: 'Environnement', type: 'choice' as const, required: true, options: ['prod', 'lab'] },
    { id: 'ram', label: 'RAM (Go)', type: 'number' as const, required: true },
    { id: 'svc', label: 'Services', type: 'multichoice' as const, required: false, options: ['web', 'db'] },
    { id: 'backup', label: 'Sauvegarder avant', type: 'boolean' as const, required: true },
    { id: 'note', label: 'Remarque', type: 'text' as const, required: false },
  ] };
  it('bloque tant que les champs requis sont vides puis envoie des réponses typées', async () => {
    const { QuestionCard } = await import('./components/QuestionCard');
    render(<QuestionCard question={question} />);
    const submit = screen.getByRole('button', { name: 'Répondre' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'lab' }));
    fireEvent.change(screen.getByLabelText('RAM (Go)'), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'db' }));
    fireEvent.click(submit);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/questions/q1/answer', { method: 'POST', json: { answers: { env: 'lab', ram: 8, svc: ['db'], backup: false } } }));
  });
  it('boutons sous 4 options, cases/radios à partir de 4', async () => {
    const { QuestionCard } = await import('./components/QuestionCard');
    render(<QuestionCard question={{ ...question, fields: [
      { id: 'a', label: 'A', type: 'choice', required: true, options: ['un', 'deux', 'trois'] },
      { id: 'b', label: 'B', type: 'choice', required: true, options: ['w', 'x', 'y', 'z'] },
      { id: 'c', label: 'C', type: 'boolean', required: true },
    ] }} />);
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'deux' }));
    fireEvent.click(screen.getByLabelText('y'));
    fireEvent.click(screen.getByRole('button', { name: 'Oui' }));
    expect(screen.getByRole('button', { name: 'deux' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Répondre' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/questions/q1/answer', { method: 'POST', json: { answers: { a: 'deux', b: 'y', c: true } } }));
  });
  it('« Passer » envoie skip', async () => {
    const { QuestionCard } = await import('./components/QuestionCard');
    render(<QuestionCard question={question} />);
    fireEvent.click(screen.getByRole('button', { name: 'Passer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/questions/q1/answer', { method: 'POST', json: { skip: true } }));
  });
});

describe('réveils, tâches, réhydratation, mémoire', () => {
  const noop = () => {};
  const props = { showPipeline: false, error: null, sendError: null, disabled: false, readOnlyMode: false, onSend: noop, onStop: noop };
  it('affiche la checklist et la puce de réveil, annulable', async () => {
    const { SessionBar } = await import('./components/SessionBar');
    render(<SessionBar conversationId="c1" onChanged={noop} meta={{ grants: [], tasks: [{ label: 'Sauvegarder', status: 'done' }, { label: 'Redémarrer', status: 'pending' }], followups: [{ id: 'f1', kind: 'timer', instruction: 'x', dueAt: new Date().toISOString() }] }} />);
    expect(screen.getByTestId('task-list').textContent).toMatch(/Étapes : 1 \/ 2/);
    expect(screen.getByTestId('followup-chip').textContent).toMatch(/Vérification prévue/);
    fireEvent.click(screen.getByRole('button', { name: 'Annuler la vérification' }));
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/followups/f1', { method: 'DELETE' });
  });
  it('un message de réveil est distingué d\'un message de l\'utilisateur', async () => {
    const { ChatFlow } = await import('./components/ChatFlow');
    render(<ChatFlow {...props} running={false} live={{ parts: [], approvals: [], steps: [] }} messages={[{ role: 'user', content: 'Vérifier Prod', origin: 'followup' }]} />);
    expect(screen.getByTestId('wake-message').textContent).toMatch(/Réveil automatique du Co-Pilote/);
  });
  it('après rechargement, les cartes en attente s\'affichent sans leur appel d\'outil', async () => {
    const { ChatFlow } = await import('./components/ChatFlow');
    render(<ChatFlow {...props} running messages={[]} live={{ parts: [], steps: [],
      approvals: [{ approvalId: 'a9', callId: 'perdu', name: 'ops_restart', moduleId: 'ops', destructive: true, args: {}, instanceId: 'i', instanceName: 'Prod', expiresAt: new Date(Date.now() + 60_000).toISOString() }],
      questions: [{ questionId: 'q9', callId: 'perdu2', title: 'On continue ?', expiresAt: '', fields: [{ id: 'ok', label: 'OK', type: 'boolean', required: true }] }] }} />);
    expect(screen.getByTestId('approval-card')).toBeTruthy();
    expect(screen.getByTestId('question-card')).toBeTruthy();
  });
  it('le réducteur ajoute puis retire une question', () => {
    const q = { questionId: 'q', callId: 'c', title: 't', fields: [], expiresAt: '' };
    let s = reduceLive({ steps: [], parts: [], approvals: [], running: true, runId: 'r', error: null, status: null }, { t: 'question', q });
    expect(s.questions).toHaveLength(1);
    s = reduceLive(s, { t: 'answered', questionId: 'q' });
    expect(s.questions).toHaveLength(0);
  });
  it('le panneau mémoire liste et supprime les notes', async () => {
    const { MemoryPanel } = await import('./components/MemoryPanel');
    apiFetch.mockResolvedValue({ items: [{ id: 'm1', text: 'Le NAS redémarre le dimanche' }] });
    render(<MemoryPanel onClose={noop} />);
    expect(await screen.findByText('Le NAS redémarre le dimanche')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Supprimer la note' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/memories/m1', { method: 'DELETE' }));
  });
});

describe('pré-approbation d\'un réveil', () => {
  const f = { id: 'f7', kind: 'timer' as const, instruction: 'x', dueAt: new Date().toISOString(), actions: [{ tool: 'docker_restart', args: { container: 'jellyfin' }, reason: 'maintenance', instanceName: 'Docker-A', destructive: true }] };
  const show = async (preapproval: 'approve' | 'ask' | null) => {
    const { SessionBar } = await import('./components/SessionBar');
    render(<SessionBar conversationId="c1" onChanged={() => {}} meta={{ tasks: [], grants: [], followups: [{ ...f, preapproval }] }} />);
  };
  it.each([['Pré-approuver', 'approve'], ['Me demander au moment', 'ask']])('%s → %s', async (label, decision) => {
    await show(null);
    expect(screen.getByTestId('preapproval').textContent).toMatch(/docker_restart · Docker-A — maintenance/);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/ologicos-copilot/followups/f7/preapproval', { method: 'POST', json: { decision } });
  });
  it('une décision prise reste modifiable', async () => {
    await show('approve');
    expect(screen.getByTestId('preapproval').textContent).toMatch(/Approuvées d’avance/);
    expect(screen.queryByRole('button', { name: 'Pré-approuver' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Me demander au moment' })).toBeTruthy();
  });
});
