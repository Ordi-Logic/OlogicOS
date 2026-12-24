// Workflows de raisonnement du Co-Pilote : validation stricte du graphe + moteur (fonctions pures, sans serveur).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_WORKFLOW, validateWorkflow, MAX_NODES } from '../../../modules/ologicos-copilot/backend/workflow/schema.js';
import { planRouting, workflowSettings, evalRule, evalCases } from '../../../modules/ologicos-copilot/backend/workflow/engine.js';
import { resolveWorkflow } from '../../../modules/ologicos-copilot/backend/workflow/index.js';
import { normalizeConfig } from '../../../modules/ologicos-copilot/backend/validate.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const n = (id, type, params = {}) => ({ id, type, params });
const e = (from, to, port) => ({ from, to, ...(port ? { port } : {}) });
const wf = (nodes, edges, extra = {}) => ({ id: 'w1', name: 'Test', nodes, edges, ...extra });
const ok = (raw) => { const v = validateWorkflow(raw); assert.ok(v.workflow, `attendu valide : ${v.error}`); return v.workflow; };
const ko = (raw, code) => assert.equal(validateWorkflow(raw).error, code);

// Graphe avec aiguillage : confiance faible → spécialiste `general` imposé ; sinon le spécialiste du routeur.
const branching = () => wf(
  [n('in', 'input'), n('i', 'intent'), n('sw', 'switch', { field: 'confidence', op: 'lt', value: 0.5 }), n('fix', 'specialist', { mode: 'fixed', specialistId: 'general' }),
    n('rt', 'specialist', { mode: 'router' }), n('t', 'tools', { keepSession: false, alwaysTools: ['ops_status'] }), n('x', 'executor', { maxToolIterations: 4 }), n('g', 'guard', { promiseGuard: false }), n('o', 'output')],
  [e('in', 'i'), e('i', 'sw'), e('sw', 'fix', 'then'), e('sw', 'rt', 'else'), e('fix', 't'), e('rt', 't'), e('t', 'x'), e('x', 'g'), e('g', 'o')],
);

test('workflow intégré : valide, et ses réglages reproduisent le pipeline historique', () => {
  const v = ok(clone(DEFAULT_WORKFLOW));
  assert.deepEqual(workflowSettings(v), { routing: true, executor: null, promiseGuard: true, failureGuard: true, verify: null });
});

test('graphe avec aiguillage valide ; réglages statiques lus sur le graphe', () => {
  assert.deepEqual(workflowSettings(ok(branching())), { routing: true, executor: null, promiseGuard: false, failureGuard: true, verify: null });
});

test('sans nœud intent : pas de routage, et aiguillage/spécialiste/outils refusés', () => {
  const plain = wf([n('in', 'input'), n('x', 'executor'), n('o', 'output')], [e('in', 'x'), e('x', 'o')]);
  assert.equal(workflowSettings(ok(plain)).routing, false);
  assert.deepEqual(workflowSettings(ok(plain)).executor, { maxToolIterations: null, systemPrompt: null }); // sans routeur : exécuteur connu d'avance
  ko(wf([n('in', 'input'), n('t', 'tools'), n('x', 'executor'), n('o', 'output')], [e('in', 't'), e('t', 'x'), e('x', 'o')]), 'requires_intent');
});

test('validation : cycle, exécuteur contourné, nœud inaccessible, type inconnu, doublons', () => {
  const d = () => clone(DEFAULT_WORKFLOW);
  const cyc = wf([n('in', 'input'), n('i', 'intent'), n('a', 'tools'), n('b', 'tools'), n('x', 'executor'), n('o', 'output')],
    [e('in', 'i'), e('i', 'a'), e('a', 'b'), e('b', 'a'), e('a', 'x'), e('x', 'o')]);
  ko(cyc, 'invalid_edges'); // `a` aurait deux sorties
  const cyc2 = wf([n('in', 'input'), n('i', 'intent'), n('a', 'tools'), n('b', 'tools'), n('x', 'executor'), n('o', 'output')],
    [e('in', 'i'), e('i', 'a'), e('a', 'b'), e('b', 'a'), e('x', 'o')]);
  ko(cyc2, 'cycle');
  const bypass = wf([n('in', 'input'), n('i', 'intent'), n('sw', 'switch', { field: 'fallback', op: 'eq', value: 'true' }), n('x', 'executor'), n('o', 'output')],
    [e('in', 'i'), e('i', 'sw'), e('sw', 'x', 'then'), e('sw', 'o', 'else'), e('x', 'o')]);
  ko(bypass, 'executor_bypassed');
  const orphan = d(); orphan.nodes.push(n('z', 'tools')); orphan.edges.push(e('z', 'exec'));
  ko(orphan, 'unreachable_node');
  const unk = d(); unk.nodes[1].type = 'shell'; ko(unk, 'unknown_node_type');
  const dup = d(); dup.nodes.push(n('exec', 'tools')); ko(dup, 'invalid_node');
  const two = d(); two.nodes.push(n('exec2', 'executor')); ko(two, 'invalid_edges'); // un 2e exécuteur doit être relié (une sortie)
  const chain = d(); chain.nodes.push(n('exec2', 'executor')); chain.edges = chain.edges.filter((e) => !(e.from === 'exec')); chain.edges.push(e('exec', 'exec2'), e('exec2', 'guard')); ko(chain, 'invalid_edge'); // un seul exécuteur par chemin
  const back = d(); back.edges.push(e('guard', 'tools')); ko(back, 'invalid_edge'); // lien vers une phase antérieure
  const first = wf([n('in', 'input'), n('i', 'intent'), n('x', 'executor'), n('o', 'output')], [e('in', 'x'), e('i', 'x'), e('x', 'o')]);
  ko(first, 'invalid_structure'); // le routeur doit ouvrir le graphe
});

test('validation : bornes, paramètres et identifiants stricts', () => {
  const d = () => clone(DEFAULT_WORKFLOW);
  const big = d(); for (let i = 0; i <= MAX_NODES; i += 1) big.nodes.push(n(`n${i}`, 'tools'));
  ko(big, 'too_many_nodes');
  const p1 = d(); p1.nodes[1].params.minConfidence = 7; ko(p1, 'invalid_params');
  const p2 = d(); p2.nodes[1].params.timeoutSec = 1; ko(p2, 'invalid_params');
  const p3 = d(); p3.nodes[5].params.maxToolIterations = 99; ko(p3, 'invalid_params');
  const p4 = d(); p4.nodes[2].params = { mode: 'fixed', specialistId: '../x' }; ko(p4, 'invalid_params');
  const p5 = d(); p5.nodes[3].params.alwaysTools = ['a b']; ko(p5, 'invalid_params');
  const p6 = d(); p6.nodes[3].params.alwaysTools = Array.from({ length: 9 }, (_, i) => `t${i}`); ko(p6, 'invalid_params');
  ko({ ...d(), id: 'bad id' }, 'invalid_id');
  ko({ ...d(), name: '' }, 'invalid_name');
  ko(null, 'invalid_workflow');
  // Les champs inconnus d'un nœud ne sont pas conservés.
  const extra = d(); extra.nodes[1].params.evil = 'x'; extra.nodes[1].script = 'rm -rf /';
  const v = ok(extra);
  assert.deepEqual(Object.keys(v.nodes[1].params).sort(), ['minConfidence', 'systemPrompt', 'timeoutSec']);
  assert.equal('script' in v.nodes[1], false);
});

test('moteur : aiguillage sur la confiance, spécialiste imposé, session et outils fixes', async () => {
  const w = ok(branching());
  const run = (route) => planRouting(w, { facts: { mode: 'full', role: 'admin' }, runIntent: async () => route });
  const low = await run({ confidence: 0.2, specialistId: 'network', recipeId: null, toolNames: [] });
  assert.equal(low.specialistId, 'general');
  assert.deepEqual(low.path, ['i', 'sw', 'fix', 't', 'x']);
  assert.equal(low.keepSession, false);
  assert.deepEqual(low.alwaysTools, ['ops_status']);
  const high = await run({ confidence: 0.9, specialistId: 'network', recipeId: null, toolNames: [] });
  assert.equal(high.specialistId, null); // le spécialiste du routeur s'applique
  assert.deepEqual(high.path, ['i', 'sw', 'rt', 't', 'x']);
});

test('moteur : le nœud intent reçoit ses paramètres ; une annulation du routeur se propage', async () => {
  const d = clone(DEFAULT_WORKFLOW); d.nodes[1].params = { minConfidence: 0.8, timeoutSec: 5 };
  let seen;
  const plan = await planRouting(ok(d), { runIntent: async (p) => { seen = p; return { confidence: 1 }; } });
  assert.deepEqual(seen, { minConfidence: 0.8, timeoutSec: 5, systemPrompt: null });
  assert.deepEqual(plan.path, ['intent', 'specialist', 'tools', 'clarify', 'exec']);
  await assert.rejects(planRouting(ok(d), { runIntent: async () => { throw new Error('aborted'); } }), /aborted/);
});

// Deux branches, un exécuteur (et son prompt) par branche, garde-fou et sortie communs.
const twoBranches = () => wf(
  [n('in', 'input'), n('i', 'intent', { systemPrompt: '  Préfère les outils réseau.  ' }),
    n('ms', 'multiswitch', { field: 'specialist', cases: [{ id: 'c1', value: 'network' }, { id: 'c2', value: 'infra' }] }),
    n('xa', 'executor', { maxToolIterations: 3, systemPrompt: 'Tu es le spécialiste réseau.' }), n('xb', 'executor', { systemPrompt: 'Tu es le spécialiste infra.' }), n('xc', 'executor'),
    n('g', 'guard'), n('o', 'output')],
  [e('in', 'i'), e('i', 'ms'), e('ms', 'xa', 'c1'), e('ms', 'xb', 'c2'), e('ms', 'xc', 'default'), e('xa', 'g'), e('xb', 'g'), e('xc', 'g'), e('g', 'o')],
);

test('plusieurs exécuteurs : un par branche, avec leur prompt ; le chemin choisit l\'exécuteur', async () => {
  const w = ok(twoBranches());
  assert.equal(w.nodes[1].params.systemPrompt, 'Préfère les outils réseau.'); // nettoyé
  const run = (specialistId) => planRouting(w, { runIntent: async () => ({ confidence: 0.9, specialistId }) });
  assert.deepEqual((await run('network')).executor, { maxToolIterations: 3, systemPrompt: 'Tu es le spécialiste réseau.' });
  assert.deepEqual((await run('infra')).path, ['i', 'ms', 'xb']);
  assert.equal((await run('infra')).executor.systemPrompt, 'Tu es le spécialiste infra.');
  assert.deepEqual((await run('database')).path, ['i', 'ms', 'xc']); // aucun cas : sortie `default`
  assert.deepEqual((await run('database')).executor, { maxToolIterations: null, systemPrompt: null });
});

test('aiguillage multiple : ports exactement égaux aux cas + default ; paramètres stricts', () => {
  const base = () => twoBranches();
  const noDefault = base(); noDefault.edges = noDefault.edges.filter((x) => x.port !== 'default'); noDefault.nodes = noDefault.nodes.filter((x) => x.id !== 'xc'); noDefault.edges = noDefault.edges.filter((x) => x.from !== 'xc');
  ko(noDefault, 'invalid_edges'); // la sortie `default` est obligatoire
  const unknownPort = base(); unknownPort.edges.find((x) => x.port === 'c2').port = 'zz'; ko(unknownPort, 'invalid_edge');
  const dupValue = base(); dupValue.nodes[2].params.cases[1].value = 'network'; ko(dupValue, 'invalid_params');
  const dupId = base(); dupId.nodes[2].params.cases[1].id = 'c1'; ko(dupId, 'invalid_params');
  const defId = base(); defId.nodes[2].params.cases[0].id = 'default'; ko(defId, 'invalid_params');
  const badField = base(); badField.nodes[2].params.field = 'confidence'; ko(badField, 'invalid_params');
  const empty = base(); empty.nodes[2].params.cases = []; ko(empty, 'invalid_params');
  const many = base(); many.nodes[2].params.cases = Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, value: `v${i}` })); ko(many, 'invalid_params');
  const badValue = base(); badValue.nodes[2].params.cases[0].value = '../x'; ko(badValue, 'invalid_params');
  // Le même lien sans port est refusé sur un nœud à plusieurs sorties, et un port sur un nœud à sortie unique aussi.
  const noPort = base(); delete noPort.edges.find((x) => x.port === 'c1').port; ko(noPort, 'invalid_edge');
  const strayPort = base(); strayPort.edges.find((x) => x.from === 'xa').port = 'then'; ko(strayPort, 'invalid_edge');
  assert.equal(evalCases({ field: 'mode', cases: [{ id: 'a', value: 'readonly' }] }, { facts: { mode: 'readonly' } }), 'a');
  assert.equal(evalCases({ field: 'role', cases: [{ id: 'a', value: 'admin' }] }, { facts: { role: 'viewer' } }), 'default');
});

test('prompts : bornés (jamais tronqués) et vides → null', () => {
  const d = () => clone(DEFAULT_WORKFLOW);
  const long = d(); long.nodes[5].params.systemPrompt = 'x'.repeat(2001); ko(long, 'invalid_params');
  const longIntent = d(); longIntent.nodes[1].params.systemPrompt = 'x'.repeat(1001); ko(longIntent, 'invalid_params');
  const notStr = d(); notStr.nodes[5].params.systemPrompt = 12; ko(notStr, 'invalid_params');
  const blank = d(); blank.nodes[5].params.systemPrompt = '   '; assert.equal(ok(blank).nodes[5].params.systemPrompt, null);
  const max = d(); max.nodes[5].params.systemPrompt = 'x'.repeat(2000); assert.equal(ok(max).nodes[5].params.systemPrompt.length, 2000);
  const tooMany = twoBranches(); for (let i = 0; i < 4; i += 1) { tooMany.nodes.push(n(`xe${i}`, 'executor')); tooMany.edges.push(e('ms', `xe${i}`, 'default'), e(`xe${i}`, 'g')); }
  ko(tooMany, 'invalid_structure'); // 7 exécuteurs : au plus 6
});

test('règles de l\'aiguillage', () => {
  const ctx = { route: { confidence: 0.4, recipeId: 'r', specialistId: 'infra', fallback: true }, facts: { mode: 'readonly', role: 'viewer' } };
  assert.equal(evalRule({ field: 'confidence', op: 'lt', value: 0.5 }, ctx), true);
  assert.equal(evalRule({ field: 'confidence', op: 'gte', value: 0.5 }, ctx), false);
  assert.equal(evalRule({ field: 'recipe', op: 'exists', value: '' }, ctx), true);
  assert.equal(evalRule({ field: 'specialist', op: 'eq', value: 'infra' }, ctx), true);
  assert.equal(evalRule({ field: 'mode', op: 'neq', value: 'full' }, ctx), true);
  assert.equal(evalRule({ field: 'role', op: 'eq', value: 'viewer' }, ctx), true);
  assert.equal(evalRule({ field: 'fallback', op: 'eq', value: 'true' }, ctx), true);
});

test('resolveWorkflow : jamais bloquant (id absent, inconnu, dépublié, invalide, base en erreur) → workflow intégré', async () => {
  const logs = [];
  const mk = (doc, boom) => ({ logger: { warn: (...a) => logs.push(a) }, db: { collection: () => ({ findOne: async () => { if (boom) throw new Error('db'); return doc; } }) } });
  const cfg = (workflowId) => normalizeConfig({ workflowId });
  assert.equal(await resolveWorkflow(mk(null), cfg(undefined)), DEFAULT_WORKFLOW);
  assert.equal(await resolveWorkflow(mk(null), cfg('default')), DEFAULT_WORKFLOW);
  assert.equal(await resolveWorkflow(mk(null), cfg('absent')), DEFAULT_WORKFLOW);
  assert.equal(await resolveWorkflow(mk({ workflow: branching(), published: false }), cfg('w1')), DEFAULT_WORKFLOW);
  assert.equal(await resolveWorkflow(mk({ workflow: { id: 'w1', name: 'x', nodes: [], edges: [] }, published: true }), cfg('w1')), DEFAULT_WORKFLOW);
  assert.equal(await resolveWorkflow(mk(null, true), cfg('w1')), DEFAULT_WORKFLOW);
  // Repli en cascade : conversation (absente/invalide) → instance → intégré.
  const chain = await resolveWorkflow(mk({ workflow: branching(), published: true }), { workflowId: 'absent-mais-doc-trouve', instanceWorkflowId: 'w1' });
  assert.equal(chain.id, 'w1');
  assert.equal(await resolveWorkflow(mk({ workflow: branching(), published: false }), { workflowId: 'a', instanceWorkflowId: 'b' }), DEFAULT_WORKFLOW);
  assert.equal(await resolveWorkflow(mk(null), { workflowId: 'default', instanceWorkflowId: 'w1' }), DEFAULT_WORKFLOW); // « intégré » explicite prime sur l'instance
  const good = await resolveWorkflow(mk({ workflow: branching(), published: true }), cfg('w1'));
  assert.equal(good.id, 'w1');
});

test('normalizeConfig : workflowId optionnel, identifiant strict', () => {
  assert.equal(normalizeConfig({}).workflowId, null);
  assert.equal(normalizeConfig({ workflowId: 'mon-flux_1' }).workflowId, 'mon-flux_1');
  assert.equal(normalizeConfig({ workflowId: '../etc' }).workflowId, null);
  assert.equal(normalizeConfig({ workflowId: 12 }).workflowId, null);
});

test('aiguillage sur une recette : id qualifié accepté (un seul point), refusé pour les autres champs', () => {
  const sw = (field, value) => wf(
    [n('in', 'input'), n('i', 'intent'), n('sw', 'switch', { field, op: 'eq', value }), n('a', 'tools'), n('b', 'tools'), n('x', 'executor'), n('o', 'output')],
    [e('in', 'i'), e('i', 'sw'), e('sw', 'a', 'then'), e('sw', 'b', 'else'), e('a', 'x'), e('b', 'x'), e('x', 'o')]);
  assert.equal(ok(sw('recipe', 'custom.backup-check')).nodes.find((x) => x.id === 'sw').params.value, 'custom.backup-check');
  ok(sw('recipe', 'provision-test-service'));
  ko(sw('recipe', 'a.b.c'), 'invalid_params');
  ko(sw('recipe', 'custom..x'), 'invalid_params');
  ko(sw('specialist', 'custom.x'), 'invalid_params');
  const multi = (value) => wf(
    [n('in', 'input'), n('i', 'intent'), n('ms', 'multiswitch', { field: 'recipe', cases: [{ id: 'c1', value }] }), n('a', 'tools'), n('b', 'tools'), n('x', 'executor'), n('o', 'output')],
    [e('in', 'i'), e('i', 'ms'), e('ms', 'a', 'c1'), e('ms', 'b', 'default'), e('a', 'x'), e('b', 'x'), e('x', 'o')]);
  ok(multi('ops.backup')); ko(multi('ops.backup.x'), 'invalid_params');
});
