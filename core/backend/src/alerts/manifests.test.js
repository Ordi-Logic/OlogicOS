// Contrat des `alertDefinitions` : chaque module.json est valide (schéma + règles sémantiques) et ses alertes sont ingérables par incident-center.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import Ajv from 'ajv';
import { semanticErrors } from '../module-loader/index.js';
import { classify } from '../../../../modules/incident-center/backend/classify.js';

const MODULES = fileURLToPath(new URL('../../../../modules', import.meta.url));
const schema = JSON.parse(readFileSync(fileURLToPath(new URL('../../../shared/schemas/module.schema.json', import.meta.url)), 'utf8'));
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
const manifests = readdirSync(MODULES).filter((d) => !d.startsWith('_') && existsSync(path.join(MODULES, d, 'module.json')))
  .map((d) => [d, JSON.parse(readFileSync(path.join(MODULES, d, 'module.json'), 'utf8'))]);

test('manifestes : schéma + sémantique valides (alertDefinitions incluses)', () => {
  for (const [dir, m] of manifests) {
    assert.ok(validate(m), `${dir}: ${JSON.stringify(validate.errors)}`);
    assert.deepEqual(semanticErrors(m, dir), [], dir);
  }
});

test('alertDefinitions : l\'incident-center ingère chaque alerte déclarée (jamais « ignore »), libellés FR/EN non vides', () => {
  let total = 0;
  for (const [dir, m] of manifests) {
    for (const d of m.alertDefinitions ?? []) {
      total += 1;
      const c = classify({ type: d.eventKey, severity: 'warning', payload: {} });
      assert.equal(c.kind, 'alert', `${dir}: ${d.eventKey} ne serait pas ingérée comme alerte`);
      assert.ok(d.label.fr.trim() && d.label.en.trim() && d.description.fr.trim() && d.description.en.trim(), d.eventKey);
    }
  }
  assert.ok(total >= 60, `catalogue attendu ≥ 60 alertes, trouvé ${total}`);
});

test('alertDefinitions : tout événement d\'alerte (état « down/offline/failed… ») d\'un module a sa définition', () => {
  // Aucun module ne doit laisser une alerte ingérée par incident-center sans règle configurable (hors liste d'exceptions justifiées).
  const EXEMPT = new Set(['ssh-bastion', 'custom-charts', 'network-topology', 'automation-engine', 'ologicos-copilot', 'incident-center']);
  for (const [dir, m] of manifests) {
    if (EXEMPT.has(dir)) continue;
    const declared = new Set((m.alertDefinitions ?? []).map((d) => d.eventKey));
    for (const e of m.events ?? []) {
      const c = classify({ type: e, severity: 'info', payload: {} });
      if (c.kind === 'alert') assert.ok(declared.has(e), `${dir}: ${e} n'est pas déclarée dans alertDefinitions`);
    }
  }
});

test('alertDefinitions : seuils par défaut cohérents (min ≤ valeur ≤ max)', () => {
  for (const [dir, m] of manifests) for (const d of m.alertDefinitions ?? []) {
    const t = d.defaultThreshold; if (!t) continue;
    assert.ok((t.min === undefined || t.value >= t.min) && (t.max === undefined || t.value <= t.max), `${dir}: ${d.eventKey}`);
  }
});
