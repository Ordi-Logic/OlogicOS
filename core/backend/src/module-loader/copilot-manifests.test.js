// Les manifestes réels déclarant `copilot.provisioning` respectent le schéma et la validation sémantique du chargeur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import Ajv from 'ajv';
import { semanticErrors } from './index.js';

const MODULES = path.resolve(import.meta.dirname, '../../../../modules');
const SCHEMA = JSON.parse(await readFile(path.resolve(import.meta.dirname, '../../../shared/schemas/module.schema.json'), 'utf8'));
const validate = new Ajv({ allErrors: true, strict: false }).compile(SCHEMA);
const manifests = [];
for (const d of await readdir(MODULES, { withFileTypes: true })) {
  if (!d.isDirectory() || d.name.startsWith('_')) continue;
  manifests.push([d.name, JSON.parse(await readFile(path.join(MODULES, d.name, 'module.json'), 'utf8'))]);
}

test('manifestes avec `copilot` : schéma + sémantique valides', () => {
  const withCopilot = manifests.filter(([, m]) => m.copilot);
  assert.ok(withCopilot.length >= 3);
  for (const [dir, m] of withCopilot) {
    assert.ok(validate(m), `${dir}: ${JSON.stringify(validate.errors)}`);
    assert.deepEqual(semanticErrors(m, dir), [], dir);
  }
});

test('`copilot.provisioning` invalide : outil de santé inconnu, secret non {secret}, champ requis oublié, placeholder inconnu', () => {
  const base = structuredClone(manifests.find(([d]) => d === 'mysql-manager')[1]);
  const mut = (fn) => { const m = structuredClone(base); fn(m.copilot.provisioning); return semanticErrors(m, 'mysql-manager').join(' | '); };
  assert.match(mut((p) => { p.healthTool = 'mysql_manager_kill_process'; }), /healthTool/);
  assert.match(mut((p) => { p.healthTool = 'inconnu'; }), /healthTool/);
  assert.match(mut((p) => { p.instanceConfig.password = 'en-clair'; }), /secret "password"/);
  assert.match(mut((p) => { delete p.instanceConfig.host; }), /champ requis "host"/);
  assert.match(mut((p) => { p.instanceConfig.host = '{oups}'; }), /placeholder inconnu/);
  assert.match(mut((p) => { p.instanceConfig.nope = 'x'; }), /absent du schéma/);
});
