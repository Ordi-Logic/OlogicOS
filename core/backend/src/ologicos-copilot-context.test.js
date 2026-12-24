// Contexte du co-pilote : résultats compacts, schémas abrégés, allègement pendant la boucle. Unités pures, sans serveur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactDeep } from '../../../modules/ologicos-copilot/backend/redact.js';
import { compactValue, compactResult, digestResult, projectResult, RESULT_MAX } from '../../../modules/ologicos-copilot/backend/compact.js';
import { llmSchema } from '../../../modules/ologicos-copilot/backend/tools.js';
import { fitLoop, requestCost, inputBudget, hasRoom, resultLimit } from '../../../modules/ologicos-copilot/backend/context.js';
import { buildSystemPrompt } from '../../../modules/ologicos-copilot/backend/prompt.js';
import { countersOf } from '../../../modules/ologicos-copilot/backend/metrics.js';

const guests = (n) => Array.from({ length: n }, (_, i) => ({ vmid: 100 + i, name: `srv-${i}`, status: i % 2 ? 'running' : 'stopped', memPct: 43.123456, tags: ['prod'], node: 'pve1' }));

test('redaction : une date reste lisible', () => {
  assert.deepEqual(redactDeep({ at: new Date('2026-01-02T03:04:05Z'), bad: new Date('x') }), { at: '2026-01-02T03:04:05.000Z', bad: null });
});

test('compactage : tableau homogène, objets différents, valeurs vides conservées', () => {
  assert.deepEqual(compactValue({ total: 3, error: null, list: [{ a: 1, b: null }, { a: 0, b: '' }, { a: 3, b: false }] }), { total: 3, list: { columns: ['a', 'b'], rows: [[1, null], [0, ''], [3, false]] } });
  assert.deepEqual(compactValue([{ a: 1 }, { b: 2 }, { c: 3 }]), [{ a: 1 }, { b: 2 }, { c: 3 }]);
  assert.deepEqual(compactValue([{ a: 1 }, { a: 2 }]), [{ a: 1 }, { a: 2 }], 'trop court pour un tableau');
  assert.deepEqual(compactValue({ x: [], y: {}, z: [null, 1] }), { x: [], y: {}, z: [null, 1] });
  assert.deepEqual(compactValue([{}, {}, {}]), [{}, {}, {}]);
  const all = { guests: guests(50) };
  const back = JSON.parse(compactResult(all)).guests;
  assert.deepEqual(back.rows.map((r) => Object.fromEntries(back.columns.map((c, i) => [c, r[i]]))), all.guests, 'aucune perte ni arrondi');
  assert.ok(compactResult(all).length < JSON.stringify(all).length * 0.65);
  assert.equal(compactResult('texte brut'), 'texte brut');
  assert.equal(compactResult(undefined), 'null');
});

test('compactage : la coupe reste sous la limite, en JSON valide, et annonce ce qui manque', () => {
  const t = JSON.parse(compactResult({ total: 900, guests: guests(900) }, 4000));
  assert.equal(t.total, 900); assert.equal(t.guests.rows.length + t.guests.omitted, 900); assert.ok(t.guests.rows.length > 20);
  const lines = Array.from({ length: 1000 }, (_, i) => `ligne ${i} "x"\n`);
  const l = JSON.parse(compactResult({ name: 'web', lines }, 3000)).lines;
  assert.equal(l[0], lines[0]); assert.equal(l.at(-1), lines.at(-1)); assert.ok(l.some((x) => /lines omitted/.test(x)));
  const cases = [
    { config: '"\\\n'.repeat(100_000), ok: true }, { a: { b: { c: guests(500) } }, d: 'x'.repeat(9000), e: guests(300) },
    Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`cle${i}`, i])), [guests(1)[0], 'y'.repeat(9000), 3], Array.from({ length: 5000 }, (_, i) => i),
    guests(400).map((g) => ({ ...g, big: 'z'.repeat(5000) })), { rows: [['x'.repeat(20_000)]], columns: ['a'] }, { [`k${'k'.repeat(9000)}`]: 1 }, { big: 10n },
  ];
  for (const max of [600, 2000, RESULT_MAX]) {
    for (const [i, c] of cases.entries()) {
      const s = compactResult(c, max);
      assert.ok(s.length <= max, `cas ${i} : ${s.length} > ${max}`);
      assert.doesNotThrow(() => JSON.parse(s), `cas ${i}`);
    }
  }
  assert.equal(JSON.parse(compactResult(cases[0], 2000)).ok, true, 'les petits champs survivent aux gros');
});

test('résumé : champs simples et nombre d\'éléments', () => {
  const d = JSON.parse(digestResult({ status: 'ok', error: null, guests: guests(80), cpu: { pct: 3 }, log: 'x'.repeat(500) }));
  assert.equal(d.summary.status, 'ok'); assert.equal(d.summary.guests, '[80 items]'); assert.deepEqual(d.summary.cpu, { pct: 3 });
  assert.ok(d.summary.log.length < 130 && !('error' in d.summary)); assert.match(d.note, /Call the tool again/);
});

test('projections : modules sans la liste des outils, recettes sans étapes sauf module demandé', () => {
  const mods = [{ id: 'ops', status: 'loaded', connectors: ['ssh'], instances: 2, tools: ['a', 'b'] }];
  assert.deepEqual(projectResult('ologicos_list_modules', {}, mods), [{ id: 'ops', status: 'loaded', instances: 2, toolCount: 2 }]);
  const rec = [{ id: 'ops.x', moduleId: 'ops', description: 'd', steps: ['s'], tools: ['a'] }];
  assert.deepEqual(projectResult('core_list_recipes', {}, rec).recipes, [{ id: 'ops.x', description: 'd' }]);
  assert.equal(projectResult('core_list_recipes', { moduleId: 'ops' }, rec), rec);
  assert.equal(projectResult('ops_status', {}, rec), rec);
});

test('schéma pour le modèle : références abrégées, original et outils sans instance intacts', () => {
  const inputSchema = { type: 'object', required: ['x'], properties: { x: { type: 'string', description: 'X' }, pw: { type: 'string' }, instanceId: { type: 'string', description: 'long' }, instanceIds: { type: 'array', maxItems: 20, items: { type: 'string' }, description: 'long' } } };
  const copy = structuredClone(inputSchema);
  assert.deepEqual(llmSchema({ moduleId: 'ops', inputSchema, approvalSecrets: { fields: ['pw'] } }).properties, { x: { type: 'string', description: 'X' }, instanceId: { type: 'string' }, instanceIds: { type: 'array', items: { type: 'string' } } });
  assert.deepEqual(inputSchema, copy);
  assert.equal(llmSchema({ moduleId: 'ops', noInstance: true, inputSchema }), inputSchema);
  assert.equal(llmSchema({ moduleId: null, inputSchema }), inputSchema);
});

const turn = (i, value, extra = {}) => {
  const shorten = (max) => compactResult(value, max);
  return [{ role: 'assistant', content: '', toolCalls: [{ id: `c${i}`, name: 't', args: {} }] }, { role: 'tool', toolCallId: `c${i}`, name: 't', content: shorten(RESULT_MAX), shorten, digest: digestResult(value), ...extra }];
};

test('boucle : 8 gros résultats tiennent dans 32K, le dernier et les échecs restent entiers', () => {
  const contextWindow = 32_768; const messages = [{ role: 'user', content: 'Analyse tout' }];
  const active = new Map([['t', { name: 't', description: 'd'.repeat(20_000) }]]);
  const req = { system: 's'.repeat(14_000), active };
  let digested = 0; const failure = `{"error":"tool_error","message":"${'e'.repeat(300)}"}`;
  for (let i = 0; i < 8; i += 1) {
    messages.push(...turn(i, { total: 900, guests: guests(900) }, i === 1 ? { content: failure, digest: undefined, shorten: undefined } : {}));
    const last = messages.at(-1).content;
    digested += fitLoop({ contextWindow, messages, ...req, past: 0 }).digested;
    assert.equal(messages.at(-1).content, last, 'dernier résultat entier');
    assert.ok(requestCost({ messages, ...req }) <= inputBudget(contextWindow));
  }
  assert.ok(digested > 0); assert.ok(messages.some((m) => m.content === failure));
  assert.equal(messages.filter((m) => m.role === 'tool').length, 8, 'chaque appel garde sa réponse');
});

test('boucle : ordre des retraits, historique par échange, dernier lot raccourci en dernier recours', () => {
  const big = 'h'.repeat(7000);
  const history = () => [{ role: 'user', content: big }, { role: 'assistant', content: big }, { role: 'user', content: 'q' }, { role: 'assistant', content: 'r' }];
  const messages = [...history(), { role: 'user', content: 'demande' }, ...turn(1, { guests: guests(100) }), ...turn(2, { guests: guests(100) })];
  const active = new Map([['keep', { name: 'keep' }], ['extra', { name: 'extra', d: 'x'.repeat(4000) }]]);
  const r = fitLoop({ contextWindow: 8192, system: 's'.repeat(8000), messages, active, past: 4, droppable: ['extra'] });
  assert.equal(r.digested, 1); assert.deepEqual(r.droppedTools, ['extra']); assert.equal(r.droppedMessages, 2);
  assert.equal(messages[0].content, 'q'); assert.ok(active.has('keep'));

  const batch = [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', toolCalls: [{ id: 'a' }, { id: 'b' }] }, turn(1, { guests: guests(300) })[1], turn(2, { guests: guests(300) })[1]];
  fitLoop({ contextWindow: 8192, system: '', messages: batch, active: new Map() });
  assert.ok(requestCost({ system: '', messages: batch, active: new Map() }) <= inputBudget(8192));
  assert.ok(JSON.parse(batch[2].content).guests.rows.length > 0);
});

test('boucle : sans fenêtre rien ne change ; le recalage sur le fournisseur déclenche plus tôt', () => {
  const mk = () => [{ role: 'user', content: 'x' }, ...turn(1, { guests: guests(200) }), ...turn(2, { guests: guests(200) })];
  const a = mk(); const before = a.map((m) => m.content);
  assert.equal(fitLoop({ system: 's'.repeat(500_000), messages: a, active: new Map() }).digested, 0);
  assert.deepEqual(a.map((m) => m.content), before);
  const run = (ratio) => fitLoop({ contextWindow: 16_384, system: 's'.repeat(2000), messages: mk(), active: new Map(), ratio }).digested;
  assert.equal(run(1), 0); assert.equal(run(2), 1);
  assert.ok(hasRoom({ used: 1e9, tokens: 1e9 })); assert.ok(!hasRoom({ contextWindow: 8192, used: 4000, tokens: 2000 }));
  assert.equal(resultLimit(undefined), RESULT_MAX); assert.ok(resultLimit(8192) < 3000);
});

test('prompt : instances groupées par module, désactivées signalées', () => {
  const p = buildSystemPrompt({ language: 'fr', modules: [], toolCount: 0, instances: [{ moduleId: 'ops', instanceId: 'i1', name: 'A "x"', hostname: 'h' }, { moduleId: 'ops', instanceId: 'i2', name: 'B', enabled: false }] });
  assert.ok(p.includes('- ops: ["i1","A \\"x\\"","h"] ["i2","B",null,"disabled"]')); assert.match(p, /`columns`/);
});

test('métriques : taille lue par outil, sans contenu', () => {
  const c = countersOf([{ type: 'tool', name: 'ops_status', status: 'ok', chars: 120 }, { type: 'tool', name: 'ops_status', status: 'ok', chars: 30 }, { type: 'tool', name: 'mauvais nom$', status: 'error', chars: 9 }]);
  assert.equal(c.result_chars_ops_status, 150); assert.equal(c.result_chars, 150); assert.ok(!Object.keys(c).some((k) => k.includes('mauvais')));
});
