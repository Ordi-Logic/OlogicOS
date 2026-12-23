import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../../locales/fr.json';
import en from '../../locales/en.json';
import type { Workflow } from '../api';
import { freshId, fromFlow, toFlow, defaultParams, tracedOrder, portsOf, freshCaseId, type FlowNode } from './model';
import { autoLayout, freeSpot, linkProblem, problems, routeLink, sourcePoint, targetPoint } from './geometry';

const apiFetch = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({ ...(await orig<typeof import('@ologicos/sdk')>()), apiFetch: (...a: unknown[]) => apiFetch(...a), useAuthRole: () => true, useInstances: () => ({ data: [{ id: 'llm1', name: 'Ollama-Local', enabled: true }] }) }));

const wf = (): Workflow => ({
  id: 'default', name: 'Default',
  nodes: [
    { id: 'in', type: 'input', params: {}, pos: { x: 0, y: 0 } },
    { id: 'intent', type: 'intent', params: { minConfidence: null, timeoutSec: null }, pos: { x: 220, y: 0 } },
    { id: 'sw', type: 'switch', params: { field: 'confidence', op: 'lt', value: 0.5 }, pos: { x: 440, y: 0 } },
    { id: 'sp', type: 'specialist', params: { mode: 'fixed', specialistId: 'general' }, pos: { x: 660, y: 0 } },
    { id: 'exec', type: 'executor', params: { maxToolIterations: null }, pos: { x: 880, y: 0 } },
    { id: 'out', type: 'output', params: {}, pos: { x: 1100, y: 0 } },
  ],
  edges: [{ from: 'in', to: 'intent' }, { from: 'intent', to: 'sw' }, { from: 'sw', to: 'sp', port: 'then' }, { from: 'sw', to: 'exec', port: 'else' }, { from: 'sp', to: 'exec' }, { from: 'exec', to: 'out' }],
});

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:ologicos-copilot', fr, true, true);
  i18n.addResourceBundle('en', 'mod:ologicos-copilot', en, true, true);
  await i18n.changeLanguage('fr');
});

describe('modèle de l\'éditeur', () => {
  it('toFlow → fromFlow restitue le graphe (ports de l\'aiguillage, positions, paramètres)', () => {
    const f = toFlow(wf());
    expect(f.nodes.find((n) => n.id === 'in')?.deletable).toBe(false);
    expect(f.nodes.find((n) => n.id === 'sw')?.deletable).toBe(true);
    expect(f.edges.find((e) => e.source === 'sw' && e.target === 'sp')?.sourceHandle).toBe('then');
    const back = fromFlow({ id: 'default', name: 'Default' }, f.nodes, f.edges);
    expect(back.nodes).toEqual(wf().nodes);
    expect(back.edges).toEqual(wf().edges);
  });
  it('fromFlow n\'émet un port que pour un aiguillage', () => {
    const f = toFlow(wf());
    const edges = f.edges.map((e) => (e.source === 'in' ? { ...e, sourceHandle: 'then' } : e));
    expect(fromFlow({ id: 'x', name: 'x' }, f.nodes, edges).edges.find((e) => e.from === 'in')).toEqual({ from: 'in', to: 'intent' });
  });
  it('linkProblem : phase et retour en arrière (une traversée de bloc est contournée, pas refusée)', () => {
    const at = (id: string, x: number, y: number) => (n: FlowNode) => (n.id === id ? { ...n, position: { x, y } } : n);
    const base = toFlow(wf()).nodes.map(at('in', 0, 0)).map(at('intent', 300, 0)).map(at('sw', 600, 0)).map(at('sp', 900, 200)).map(at('exec', 1200, 0)).map(at('out', 1500, 0));
    expect(linkProblem(base, { source: 'intent', target: 'sw' })).toBeNull();
    expect(linkProblem(base, { source: 'intent', target: 'sp' })).toBeNull(); // sw est sur la trajectoire : le lien le contourne
    expect(linkProblem(base, { source: 'exec', target: 'sp' })).toBe('rank');
    expect(linkProblem(base, { source: 'intent', target: 'in' })).toBe('rank');
    expect(linkProblem(base, { source: 'out', target: 'exec' })).toBe('rank');
    expect(linkProblem(base, { source: 'sw', target: 'sw' })).toBe('rank');
    expect(linkProblem(base, { source: 'sw', target: 'nope' })).toBe('rank');
    expect(linkProblem(base, { source: 'sw', target: 'exec', sourceHandle: 'else' })).toBeNull(); // sp est plus bas : le lien passe au-dessus
    // Cible à gauche de la source : plus un problème (la position est libre) ; le lien est routé autour des blocs.
    const back = base.map(at('sp', 300, 200));
    expect(linkProblem(back, { source: 'sw', target: 'sp', sourceHandle: 'then' })).toBeNull();
    const rb = routeLink(back, { source: 'sw', target: 'sp' }, sourcePoint(back.find((n) => n.id === 'sw')!, 'then'), targetPoint(back.find((n) => n.id === 'sp')!));
    expect(rb).not.toBeNull(); expect(rb!.path).toMatch(/^M /);
    // Un bloc sur la trajectoire du lien : accepté, le trajet le contourne.
    const blocked = base.map(at('sp', 900, 0));
    expect(linkProblem(blocked, { source: 'sw', target: 'exec', sourceHandle: 'else' })).toBeNull();
    const s = blocked.find((n) => n.id === 'sw')!; const t = blocked.find((n) => n.id === 'exec')!;
    const r = routeLink(blocked, { source: 'sw', target: 'exec' }, sourcePoint(s, 'else'), targetPoint(t));
    expect(r).not.toBeNull(); expect(r!.path).toMatch(/^M /);
    // Lien libre : courbe par défaut.
    expect(routeLink(base, { source: 'intent', target: 'sw' }, sourcePoint(base.find((n) => n.id === 'intent')!), targetPoint(base.find((n) => n.id === 'sw')!))).toBeNull();
  });
  it('problems : chevauchements et retours en arrière détectés ; autoLayout les résout', () => {
    const f = toFlow(wf()); // le fixture aligne tout sur une rangée : le lien « sinon » traverse le spécialiste, mais il est contourné
    expect(problems(f.nodes, f.edges).edges.size).toBe(0);
    const laid = autoLayout(f.nodes, f.edges);
    const p = problems(laid, f.edges);
    expect(p.edges.size).toBe(0); expect(p.overlaps.size).toBe(0);
    const x = (id: string) => laid.find((n) => n.id === id)!.position.x;
    expect(x('in')).toBeLessThan(x('intent')); expect(x('intent')).toBeLessThan(x('sw')); expect(x('sw')).toBeLessThan(x('sp')); expect(x('sp')).toBeLessThan(x('exec')); expect(x('exec')).toBeLessThan(x('out'));
    // Deux blocs superposés sont signalés puis écartés.
    const stacked = f.nodes.map((n) => (n.id === 'sp' ? { ...n, position: { ...f.nodes.find((m) => m.id === 'sw')!.position } } : n));
    expect(problems(stacked, f.edges).overlaps.has('sp')).toBe(true);
    expect(problems(autoLayout(stacked, f.edges), f.edges).overlaps.size).toBe(0);
  });
  it('autoLayout : la chaîne par défaut reste sur une rangée', () => {
    const chain = toFlow({ ...wf(), nodes: wf().nodes.filter((n) => n.id !== 'sw' && n.id !== 'sp'), edges: [{ from: 'in', to: 'intent' }, { from: 'intent', to: 'exec' }, { from: 'exec', to: 'out' }] });
    const laid = autoLayout(chain.nodes, chain.edges);
    expect(new Set(laid.map((n) => n.position.y)).size).toBe(1);
  });
  it('freeSpot : évite les blocs et les liens existants', () => {
    const { nodes, edges } = toFlow(wf()); const laid = autoLayout(nodes, edges);
    const onNode = laid.find((n) => n.id === 'intent')!.position;
    const spot = freeSpot(laid, edges, { ...onNode }, 52);
    const withNew = [...laid, { id: 'n', type: 'step', position: spot, data: { type: 'tools', params: defaultParams('tools') } } as FlowNode];
    expect(problems(withNew, edges).overlaps.has('n')).toBe(false);
    expect(problems(withNew, edges).edges.size).toBe(0);
  });
  it('aiguillage multiple : ports = cas + default, identifiants de cas libres, ports dans fromFlow', () => {
    expect(portsOf('multiswitch', { cases: [{ id: 'c1', value: 'a' }, { id: 'c2', value: 'b' }] })).toEqual(['c1', 'c2', 'default']);
    expect(portsOf('switch', {})).toEqual(['then', 'else']); expect(portsOf('executor', {})).toBeNull();
    expect(freshCaseId([{ id: 'c1', value: 'a' }, { id: 'c3', value: 'c' }])).toBe('c2');
    const g: Workflow = { id: 'm', name: 'M', nodes: [
      { id: 'in', type: 'input', params: {} }, { id: 'i', type: 'intent', params: defaultParams('intent') },
      { id: 'ms', type: 'multiswitch', params: { field: 'specialist', cases: [{ id: 'c1', value: 'infra' }] } },
      { id: 'xa', type: 'executor', params: defaultParams('executor') }, { id: 'xb', type: 'executor', params: defaultParams('executor') }, { id: 'o', type: 'output', params: {} }],
      edges: [{ from: 'in', to: 'i' }, { from: 'i', to: 'ms' }, { from: 'ms', to: 'xa', port: 'c1' }, { from: 'ms', to: 'xb', port: 'default' }, { from: 'xa', to: 'o' }, { from: 'xb', to: 'o' }] };
    const f = toFlow(g);
    const back = fromFlow({ id: 'm', name: 'M' }, f.nodes, f.edges);
    expect(back.edges.filter((e) => e.from === 'ms').map((e) => e.port).sort()).toEqual(['c1', 'default']);
    expect(back.edges.find((e) => e.from === 'xa')).toEqual({ from: 'xa', to: 'o' });
  });
  it('freshId et paramètres par défaut', () => {
    expect(freshId('tools', ['tools-1', 'tools-2'])).toBe('tools-3');
    expect(defaultParams('guard')).toEqual({ promiseGuard: true, failureGuard: true });
    expect(defaultParams('executor')).toEqual({ maxToolIterations: null, systemPrompt: null });
    expect(defaultParams('input')).toEqual({});
  });
});

describe('exécution à blanc', () => {
  it('tracedOrder : entrée, parcours du serveur, puis suite unique jusqu\'à la sortie ; la branche non prise est exclue', () => {
    const { nodes, edges } = toFlow(wf());
    const order = tracedOrder(nodes, edges, ['intent', 'sw', 'sp', 'exec']);
    expect(order).toEqual(['in', 'intent', 'sw', 'sp', 'exec', 'out']);
  });
});

describe('éditeur', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === 'PUT') return { ok: true, workflow: { ...wf(), id: 'x', name: 'Copie' } };
      if (url.endsWith('/workflows')) return { workflows: [{ id: 'default', name: 'Default', description: '', published: true, builtin: true, nodeCount: 6 }] };
      if (url.endsWith('/workflows/default')) return { workflow: wf(), published: true, builtin: true };
      if (url.endsWith('/specialists')) return { specialists: [{ id: 'general', icon: 'layers', enabled: true, moduleIds: [] }, { id: 'infra', icon: 'server', enabled: true, moduleIds: [] }] };
      if (url.endsWith('/tools')) return { tools: [{ name: 'ops_status' }] };
      return {};
    });
  });

  it('workflow intégré : affiché en lecture seule (pas de palette ni d\'enregistrement)', async () => {
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    expect(await screen.findByTestId('wf-builtin-note')).toBeTruthy();
    expect(await screen.findByTestId('wf-node-intent')).toBeTruthy();
    expect(screen.queryByTestId('wf-add-switch')).toBeNull();
    expect(screen.queryByRole('button', { name: fr.workflow.save })).toBeNull();
    expect(screen.getByRole('button', { name: fr.workflow.duplicate })).toBeTruthy();
  });

  it('dupliquer → palette, ajout d\'un bloc, enregistrement (PUT avec le graphe complet)', async () => {
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    await screen.findByTestId('wf-node-intent');
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.duplicate }));
    // L'aiguillage est le seul bloc ajoutable à plusieurs exemplaires ; le routeur existe déjà (singleton).
    expect((screen.getByTestId('wf-add-intent') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('wf-add-tools'));
    expect(await screen.findByTestId('wf-inspector')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.save }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(true));
    const put = apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    expect(String(put[0])).toMatch(/\/workflows\/flow-/);
    expect(put[1].json.workflow.nodes).toHaveLength(7);
    expect(put[1].json.workflow.nodes.some((n: { id: string; type: string }) => n.type === 'tools' && n.id === 'tools-1')).toBe(true);
    expect(put[1].json.published).toBe(true);
    expect(await screen.findByText(fr.workflow.saved)).toBeTruthy();
  });

  it('glisser-déposer depuis la palette : le bloc est créé et sélectionné ; bloc interdit ignoré', async () => {
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    await screen.findByTestId('wf-node-intent');
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.duplicate }));
    const mime = 'application/x-ologicos-workflow-node';
    const drop = (type: string) => fireEvent.drop(screen.getByTestId('wf-canvas'), { clientX: 300, clientY: 200, dataTransfer: { types: [mime], getData: (k: string) => (k === mime ? type : '') } });
    expect(screen.getByTestId('wf-add-multiswitch').getAttribute('draggable')).toBe('true');
    drop('multiswitch');
    expect(await screen.findByTestId('wf-node-multiswitch-1')).toBeTruthy();
    expect(screen.getByTestId('wf-port-multiswitch-1-default')).toBeTruthy();
    drop('intent'); // déjà présent : refusé
    drop('input'); // hors palette : ignoré
    drop('nimporte');
    expect(document.querySelectorAll('[data-testid^="wf-node-"]').length).toBe(7);
  });

  it('plusieurs exécuteurs et prompt système : saisi dans le panneau, enregistré dans le graphe', async () => {
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    await screen.findByTestId('wf-node-exec');
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.duplicate }));
    fireEvent.click(screen.getByTestId('wf-add-executor'));
    expect(await screen.findByTestId('wf-node-executor-1')).toBeTruthy();
    fireEvent.change(await screen.findByTestId('wf-systemPrompt'), { target: { value: 'Réponds en une ligne.' } });
    expect(screen.getByTestId('wf-node-executor-1').textContent).toContain(fr.workflow.promptSet);
    fireEvent.click(screen.getByTestId('wf-node-intent'));
    fireEvent.change(await screen.findByTestId('wf-systemPrompt'), { target: { value: 'Préfère le réseau.' } });
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.save }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(true));
    const nodes = apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')![1].json.workflow.nodes as { id: string; type: string; params: Record<string, unknown> }[];
    expect(nodes.filter((n) => n.type === 'executor')).toHaveLength(2);
    expect(nodes.find((n) => n.id === 'executor-1')!.params.systemPrompt).toBe('Réponds en une ligne.');
    expect(nodes.find((n) => n.id === 'intent')!.params.systemPrompt).toBe('Préfère le réseau.');
  });

  it('aiguillage multiple : ajouter/retirer un cas crée/supprime la sortie correspondante', async () => {
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    await screen.findByTestId('wf-node-intent');
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.duplicate }));
    fireEvent.click(screen.getByTestId('wf-add-multiswitch'));
    const cases = await screen.findByTestId('wf-cases');
    expect(screen.queryByTestId('wf-port-multiswitch-1-c2')).toBeNull();
    fireEvent.click(cases.querySelector('button:not([aria-label])')!); // « Ajouter un cas »
    expect(await screen.findByTestId('wf-port-multiswitch-1-c2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.removeCase.replace('{{n}}', '2') }));
    await waitFor(() => expect(screen.queryByTestId('wf-port-multiswitch-1-c2')).toBeNull());
    expect(screen.getByTestId('wf-port-multiswitch-1-c1')).toBeTruthy();
  });

  it('erreur du serveur : message traduit par code', async () => {
    const { ApiError } = await import('@ologicos/sdk');
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === 'PUT') throw new ApiError(400, 'executor_bypassed');
      if (url.endsWith('/workflows')) return { workflows: [{ id: 'default', name: 'Default', description: '', published: true, builtin: true, nodeCount: 6 }] };
      if (url.endsWith('/workflows/default')) return { workflow: wf(), published: true, builtin: true };
      return url.endsWith('/specialists') ? { specialists: [] } : { tools: [] };
    });
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    await screen.findByTestId('wf-node-intent');
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.duplicate }));
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.save }));
    expect((await screen.findByRole('alert')).textContent).toBe(fr.workflow.errors.executor_bypassed);
  });

  it('inspecteur : un bloc sélectionné expose ses paramètres', async () => {
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    fireEvent.click(await screen.findByTestId('wf-node-sw'));
    const panel = await screen.findByTestId('wf-inspector');
    expect(panel.textContent).toContain(fr.workflow.nodes.switch.name);
    expect(panel.querySelectorAll('select').length).toBeGreaterThanOrEqual(2);
  });

  it('test à blanc : envoie le graphe affiché, colore le parcours, affiche le routeur et les outils chargés', async () => {
    const trace = { status: 'planned', routed: true, workflowId: 'w', specialist: 'infra', recipe: null, toolCount: 9, tools: ['ops_status'], allowedCount: 40, durationMs: 420, path: ['intent', 'sw', 'sp', 'exec'],
      steps: [{ step: 'intent', status: 'ok', ts: '', confidence: 0.82, reasoning: 'Question d\'état.' }] };
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => (url.endsWith('/workflows/test') ? trace : base(url, opts)));
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    await screen.findByTestId('wf-node-intent');
    fireEvent.change(screen.getByLabelText(fr.workflow.test.message), { target: { value: 'état du pare-feu ?' } });
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.test.run }));
    const result = await screen.findByTestId('wf-test-result');
    expect(result.textContent).toContain('82');
    expect(result.textContent).toContain('ops_status');
    expect(result.textContent).toContain(`${fr.workflow.nodes.input.name} → ${fr.workflow.nodes.intent.name}`);
    const call = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/workflows/test'))!;
    expect(call[1].json).toMatchObject({ instanceId: 'llm1', message: 'état du pare-feu ?' });
    expect(call[1].json.workflow.nodes).toHaveLength(6);
    expect(screen.getByTestId('wf-node-sw').getAttribute('data-trace')).toBe('visited');
    expect(screen.getByTestId('wf-node-out').getAttribute('data-trace')).toBe('visited');
    // La zone de test se referme : résultat et coloration du canevas disparaissent ; on peut la rouvrir.
    fireEvent.click(screen.getByTestId('wf-test-close'));
    expect(screen.queryByTestId('wf-test-result')).toBeNull();
    expect(screen.queryByLabelText(fr.workflow.test.message)).toBeNull();
    expect(screen.getByTestId('wf-node-sw').getAttribute('data-trace') ?? '').toBe('');
    fireEvent.click(screen.getByTestId('wf-test-open'));
    expect(screen.getByLabelText(fr.workflow.test.message)).toBeInTheDocument();
  });

  it('test à blanc : erreur serveur traduite, aucun résultat affiché', async () => {
    const { ApiError } = await import('@ologicos/sdk');
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => { if (url.endsWith('/workflows/test')) throw new ApiError(400, 'cycle'); return base(url, opts); });
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    await screen.findByTestId('wf-node-intent');
    fireEvent.change(screen.getByLabelText(fr.workflow.test.message), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.test.run }));
    expect((await screen.findByRole('alert')).textContent).toBe(fr.workflow.errors.cycle);
    expect(screen.queryByTestId('wf-test-result')).toBeNull();
  });
});

describe('sélecteur de workflow du chat', () => {
  const lists = (items: { id: string; name: string; builtin: boolean; published: boolean }[]) => apiFetch.mockImplementation(async () => ({ workflows: items.map((w) => ({ ...w, description: '', nodeCount: 6 })) }));
  it('propose l\'intégré et les workflows publiés ; remonte le choix', async () => {
    lists([{ id: 'default', name: 'Default', builtin: true, published: true }, { id: 'a', name: 'Alpha', builtin: false, published: true }, { id: 'b', name: 'Brouillon', builtin: false, published: false }]);
    const { WorkflowPicker } = await import('../components/WorkflowPicker');
    const onChange = vi.fn();
    render(<WorkflowPicker value="" onChange={onChange} />);
    const select = await screen.findByTestId('chat-workflow') as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3)); // défaut de l'instance, intégré, Alpha (le brouillon est exclu)
    expect([...select.options].map((o) => o.textContent)).toEqual([fr.workflow.chat.inherit, fr.workflow.builtinName, 'Alpha']);
    fireEvent.change(select, { target: { value: 'a' } });
    expect(onChange).toHaveBeenCalledWith('a');
  });
  it('masqué quand aucun workflow personnalisé n\'existe et qu\'aucun n\'est choisi', async () => {
    lists([{ id: 'default', name: 'Default', builtin: true, published: true }]);
    const { WorkflowPicker } = await import('../components/WorkflowPicker');
    const { container } = render(<WorkflowPicker value="" onChange={() => {}} />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(container.querySelector('[data-testid="chat-workflow"]')).toBeNull();
  });
  it('conserve un choix devenu introuvable (workflow supprimé) au lieu de le perdre', async () => {
    lists([{ id: 'default', name: 'Default', builtin: true, published: true }]);
    const { WorkflowPicker } = await import('../components/WorkflowPicker');
    render(<WorkflowPicker value="supprime" onChange={() => {}} />);
    const select = await screen.findByTestId('chat-workflow') as HTMLSelectElement;
    expect(select.value).toBe('supprime');
  });
});

describe('onglets Routeur et Spécialistes', () => {
  const spec = (o: Record<string, unknown>) => ({ id: 'general', builtin: true, icon: 'layers', name: null, enabled: true, moduleIds: [], categories: [], prompt: 'P', defaultPrompt: 'P', toolNames: [], recipeIds: [], customized: false, model: null, ...o });
  it('le routeur : charge les réglages globaux, clé jamais affichée, enregistre, teste et réinitialise', async () => {
    apiFetch.mockImplementation(async (url: string, o?: { method?: string }) => {
      if (url.includes('/router') && !o?.method) return { config: { routingEnabled: true, routingMinConfidence: 0.3, intentSameAsMain: false, intentProviderType: 'ollama', intentBaseUrl: 'http://10.0.0.6:11434', intentApiKey: '********', intentModelName: 'qwen', intentTemperature: 0, intentTimeoutSec: 30, routerPrompt: '' }, custom: true, defaultPrompt: 'DEF' };
      if (url.endsWith('/test-connection')) return { ok: true, reachable: true, modelFound: true, jsonOutput: true, code: null };
      return { ok: true };
    });
    const { RouterTab } = await import('./RouterTab');
    render(<RouterTab />);
    const key = await screen.findByLabelText(fr.workflow.router.apiKey) as HTMLInputElement;
    expect(key.value).toBe('');
    fireEvent.change(screen.getByLabelText(fr.workflow.router.prompt), { target: { value: 'Route {max}' } });
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.router.save }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(true));
    const put = apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')![1].json;
    expect(put.routerPrompt).toBe('Route {max}'); expect(put.intentApiKey).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: fr.settings.intent.test }));
    await waitFor(() => expect(screen.getByTestId('intent-test-result').textContent).toMatch(/oui/));
    expect(apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))![1].json.target).toBe('intent');
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.router.reset }));
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.router.confirmReset }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => String(c[0]).endsWith('/router/reset'))).toBe(true));
  });
  it('le périmètre se choisit dans des listes, s\'affiche en chips et détaille les recettes', async () => {
    const list = [spec({ id: 'general' }), spec({ id: 'infra', recipeIds: ['ops.backup'], moduleIds: ['ops'] })];
    apiFetch.mockImplementation(async (url: string, o?: { method?: string }) => {
      if (url.endsWith('/tools')) return { tools: [{ name: 'ops_status' }, { name: 'ops_restart' }], modules: [{ id: 'ops' }, { id: 'core' }] };
      if (url.endsWith('/recipes')) return { recipes: [{ id: 'ops.backup', moduleId: 'ops', category: 'infra', builtin: false, description: 'Sauvegarde', triggers: ['sauvegarde'], tools: ['ops_status'], steps: ['Vérifier', 'Lancer'] }], modules: [{ id: 'ops', category: 'infra' }], categories: ['infra'] };
      if (url.endsWith('/specialists') && !o?.method) return { specialists: list, max: 20 };
      return { ok: true, specialist: list[0] };
    });
    const { SpecialistsTab } = await import('./SpecialistsTab');
    render(<SpecialistsTab onChanged={() => {}} />);
    fireEvent.click(await screen.findByTestId('spec-item-infra'));
    expect(await screen.findByTestId('spec-modules-chip-ops')).toBeTruthy();
    const tools = within(screen.getByTestId('spec-tools')).getByRole('combobox');
    fireEvent.focus(tools); fireEvent.change(tools, { target: { value: 'restart' } });
    fireEvent.click(await screen.findByRole('button', { name: /ops_restart/ }));
    expect(screen.getByTestId('spec-tools-chip-ops_restart')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Retirer ops_restart/ }));
    expect(screen.queryByTestId('spec-tools-chip-ops_restart')).toBeNull();
    const det = await screen.findByTestId('spec-recipe-ops.backup');
    expect(det.textContent).toMatch(/Sauvegarde/); expect(det.textContent).toMatch(/sauvegarde/); expect(det.textContent).toMatch(/Lancer/); expect(det.textContent).toMatch(/ops_status/);
  });
  it('les spécialistes : liste dynamique, ajout, validation, suppression et réinitialisation avec confirmation', async () => {
    let list = [spec({ id: 'general' }), spec({ id: 'infra', customized: true, name: null }), spec({ id: 'backups', builtin: false, name: { fr: 'Sauvegardes', en: 'Backups' }, defaultPrompt: null })];
    apiFetch.mockImplementation(async (url: string, o?: { method?: string; json?: Record<string, unknown> }) => {
      if (url.endsWith('/tools')) return { tools: [{ name: 'ops_status' }], modules: [{ id: 'ops' }] };
      if (url.endsWith('/specialists') && !o?.method) return { specialists: list, max: 20 };
      if (o?.method === 'DELETE') { list = list.filter((s) => !url.endsWith(`/${s.id}`)); return { ok: true }; }
      return { ok: true, specialist: list[0] };
    });
    const { SpecialistsTab } = await import('./SpecialistsTab');
    render(<SpecialistsTab onChanged={() => {}} />);
    expect(await screen.findByTestId('spec-item-backups')).toBeTruthy();
    expect(screen.getByTestId('spec-item-backups').textContent).toMatch(/Sauvegardes/);
    // Nouveau : identifiant invalide ⇒ enregistrement bloqué.
    fireEvent.click(screen.getByTestId('spec-add'));
    fireEvent.change(screen.getByLabelText(/^Identifiant \(a-z/), { target: { value: 'Bad Id' } });
    expect((screen.getByRole('button', { name: fr.workflow.specialists.save }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^Identifiant \(a-z/), { target: { value: 'nouveau' } });
    fireEvent.change(screen.getByLabelText(/^Nom \(français\)/), { target: { value: 'Nouveau' } });
    fireEvent.change(screen.getByLabelText(fr.workflow.specialists.prompt), { target: { value: 'Specialist role: x' } });
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.specialists.save }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => String(c[0]).endsWith('/specialists/nouveau') && c[1]?.method === 'PUT')).toBe(true));
    const body = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/specialists/nouveau'))![1].json;
    expect(body.name).toEqual({ fr: 'Nouveau', en: 'Nouveau' }); expect(body.model).toBeNull();
    // Suppression d'un personnalisé : confirmation requise.
    fireEvent.click(await screen.findByTestId('spec-item-backups'));
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.specialists.delete }));
    expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.specialists.confirmDelete }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => String(c[0]).endsWith('/specialists/backups') && c[1]?.method === 'DELETE')).toBe(true));
    // Réinitialisation d'un défaut modifié.
    fireEvent.click(await screen.findByTestId('spec-item-infra'));
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.specialists.reset }));
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.specialists.confirmReset }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => String(c[0]).endsWith('/specialists/infra/reset'))).toBe(true));
  });
  it('l\'éditeur expose les cinq onglets et garde le canevas monté', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/workflows') ? { workflows: [] } : url.includes('/workflows/') ? { workflow: wf(), published: true, builtin: true } : url.endsWith('/specialists') ? { specialists: [], max: 20 } : { tools: [], modules: [] }));
    const { WorkflowEditor } = await import('./WorkflowEditor');
    render(<WorkflowEditor onClose={() => {}} />);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([fr.workflow.tabs.workflow, fr.workflow.tabs.router, fr.workflow.tabs.specialists, fr.workflow.tabs.recipes, fr.workflow.tabs.eval]);
    fireEvent.click(screen.getByTestId('wf-tab-specialists'));
    expect(await screen.findByTestId('specialists-tab')).toBeTruthy();
    expect(screen.getByTestId('workflow-editor')).toBeTruthy();
    fireEvent.click(screen.getByTestId('wf-tab-workflow'));
    await waitFor(() => expect(screen.queryByTestId('specialists-tab')).toBeNull());
  });
});

describe('onglet Recettes', () => {
  const cat = (extra: Record<string, unknown>[] = []) => ({
    recipes: [
      { id: 'provision-test-service', moduleId: null, category: null, builtin: true, description: 'Déployer', triggers: ['sandbox'], tools: ['core_create_instance'], steps: ['Choisir', 'Déployer'] },
      ...extra,
    ], modules: [], categories: [],
  });
  it('liste en lecture seule les recettes intégrées, duplique en copie personnalisée et enregistre', async () => {
    let list: Record<string, unknown>[] = [];
    apiFetch.mockImplementation(async (url: string, o?: { method?: string; json?: Record<string, unknown> }) => {
      if (url.endsWith('/tools')) return { tools: [{ name: 'ops_status' }, { name: 'core_create_instance' }], modules: [] };
      if (url.endsWith('/recipes') && !o?.method) return cat(list);
      if (url.includes('/recipes/custom/') && o?.method === 'PUT') {
        list = [{ id: `custom.${url.split('/').pop()}`, moduleId: null, category: null, builtin: false, custom: true, enabled: true, description: String(o.json?.description), triggers: o.json?.triggers, tools: o.json?.tools, steps: o.json?.steps }];
        return { ok: true };
      }
      return { ok: true };
    });
    const { RecipesTab } = await import('./RecipesTab');
    render(<RecipesTab />);
    // Recette intégrée : lecture seule (aucun bouton Enregistrer), détails visibles.
    expect((await screen.findByTestId('recipe-readonly')).textContent).toMatch(/Déployer|Choisir/);
    expect(screen.queryByRole('button', { name: fr.workflow.recipes.save })).toBeNull();
    fireEvent.click(screen.getByTestId('recipe-duplicate'));
    // Copie : identifiant dérivé conforme, champs éditables, étapes reprises.
    const slug = (await screen.findByPlaceholderText('backup-check')) as HTMLInputElement;
    expect(slug.value).toBe('provision-test-service-copy');
    expect((screen.getByLabelText(fr.workflow.recipes.stepN.replace('{{n}}', '1')) as HTMLTextAreaElement).value).toBe('Choisir');
    // Identifiant invalide ou aucune étape ⇒ enregistrement bloqué.
    fireEvent.change(slug, { target: { value: 'Bad Id' } });
    expect((screen.getByRole('button', { name: fr.workflow.recipes.save }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(slug, { target: { value: 'my-recipe' } });
    expect((screen.getByRole('button', { name: fr.workflow.recipes.save }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.recipes.save }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(true));
    const call = apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    expect(String(call[0])).toMatch(/\/recipes\/custom\/my-recipe$/);
    expect(call[1].json.steps).toEqual(['Choisir', 'Déployer']); expect(call[1].json.persistent).toBeUndefined();
    // Après rechargement la recette est listée sous `custom.` et reste éditable.
    expect(await screen.findByTestId('recipe-item-custom.my-recipe')).toBeTruthy();
  });
  it('ajouter, réordonner et retirer des étapes ; supprimer demande une confirmation', async () => {
    let list: Record<string, unknown>[] = [{ id: 'custom.a-b', moduleId: null, category: null, builtin: false, custom: true, enabled: true, description: 'd', triggers: [], tools: [], steps: ['un', 'deux'] }];
    apiFetch.mockImplementation(async (url: string, o?: { method?: string }) => {
      if (url.endsWith('/tools')) return { tools: [], modules: [] };
      if (url.endsWith('/recipes') && !o?.method) return cat(list);
      if (o?.method === 'DELETE') { list = []; return { ok: true }; }
      return { ok: true };
    });
    const { RecipesTab } = await import('./RecipesTab');
    render(<RecipesTab />);
    fireEvent.click(await screen.findByTestId('recipe-item-custom.a-b'));
    const step = (n: number) => screen.getByLabelText(fr.workflow.recipes.stepN.replace('{{n}}', String(n))) as HTMLTextAreaElement;
    fireEvent.click(screen.getAllByRole('button', { name: fr.workflow.recipes.moveDown })[0]);
    expect(step(1).value).toBe('deux'); expect(step(2).value).toBe('un');
    fireEvent.click(screen.getByTestId('recipe-add-step'));
    expect(step(3).value).toBe('');
    fireEvent.click(screen.getAllByRole('button', { name: fr.workflow.recipes.removeStep })[2]);
    expect(screen.queryByLabelText(fr.workflow.recipes.stepN.replace('{{n}}', '3'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.recipes.delete }));
    expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: fr.workflow.recipes.confirmDelete }));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => c[1]?.method === 'DELETE' && /\/recipes\/custom\/a-b$/.test(String(c[0])))).toBe(true));
  });
  it('FR et EN : mêmes clés workflow.recipes et onglet déclaré', () => {
    expect(Object.keys(en.workflow.recipes).sort()).toEqual(Object.keys(fr.workflow.recipes).sort());
    expect(en.workflow.tabs.recipes).toBeTruthy(); expect(fr.workflow.tabs.recipes).toBeTruthy();
    for (const k of ['invalid_recipe', 'too_many_recipes', 'recipe_in_use']) { expect((en.workflow.errors as Record<string, string>)[k]).toBeTruthy(); expect((fr.workflow.errors as Record<string, string>)[k]).toBeTruthy(); }
  });
});

describe('onglet Évaluation', () => {
  it('liste les cas, lance l\'évaluation et détaille les échecs', async () => {
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/eval/cases')) return { cases: [{ id: 'c1', message: 'Redémarre Prod', specialist: 'infra', tools: [], targets: [], action: null, enabled: true }], max: 60 };
      if (url.endsWith('/metrics')) return { days: 30, totals: { runs: 3 } };
      return { total: 1, run: 1, passed: 0, results: [{ id: 'c1', ok: false, failures: [{ check: 'specialist', expected: 'infra', got: 'general' }] }] };
    });
    const { EvalTab } = await import('./EvalTab');
    render(<EvalTab />);
    expect(await screen.findByText('Redémarre Prod')).toBeTruthy();
    fireEvent.click(screen.getByText('Lancer l\'évaluation'));
    expect(await screen.findByText('0 / 1 réussis')).toBeTruthy();
    expect(screen.getByTestId('eval-case-c1').textContent).toContain('Spécialiste : infra (general)');
  });
});
