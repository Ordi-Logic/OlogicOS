// Les `credentialSlots` des modules réels : valides, et chacun s'applique à une entrée de chaque type déclaré.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import Ajv from 'ajv';
import { semanticErrors } from '../module-loader/index.js';
import { applySlot, slotsOf } from './slots.js';
import path from 'node:path';
import { listModuleDirs, ALL_EDITIONS } from '../test-module-paths.js';

const validate = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync(new URL('../../../shared/schemas/module.schema.json', import.meta.url))));
const sample = {
  username_password: { username: 'u', password: 'p' },
  ssh_key: { username: 'u', privateKey: 'k' },
  api_token: { token: 't', tokenSecret: 's' },
  snmp_v3: { username: 'u', authProtocol: 'SHA', authKey: 'a', privProtocol: 'AES', privKey: 'b' },
  certificate: { certificatePem: 'c', privateKeyPem: 'k' },
  secure_note: { content: 'mongodb://u:p@h/db' },
};
const manifests = listModuleDirs().map(({ id, dir }) => [id, JSON.parse(readFileSync(path.join(dir, 'module.json')))]);
const withSlots = manifests.filter(([, m]) => slotsOf(m).length);

test('les modules à secrets déclarent des credentialSlots', { skip: !ALL_EDITIONS }, () => {
  assert.equal(withSlots.length, 34);
});

for (const [id, m] of withSlots) {
  test(`${id} : credentialSlots valides et applicables`, () => {
    assert.ok(validate(m), JSON.stringify(validate.errors));
    assert.deepEqual(semanticErrors(m, id), []);
    for (const slot of slotsOf(m)) for (const a of slot.accepts) {
      const { values } = applySlot(m, slot, a.type, sample[a.type]);
      for (const [from, field] of Object.entries(a.map)) if (from in sample[a.type]) assert.ok(field in values, `${slot.id}/${a.type} → ${field}`);
    }
  });
}
