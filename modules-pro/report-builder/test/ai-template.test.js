// Outils MCP de création IA : modèle de rapport.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toTemplate, checkDeliveryIds } from '../backend/ai-template.js';
import { createTemplate } from '../backend/mcp.js';

test('toTemplate : mappage nominal, heure, période', () => {
  const r = toTemplate({ name: 'Bilan', timeRange: '30d', sections: [{ type: 'text-notes', title: 'Notes', config: { markdown: 'x' } }], schedule: { enabled: true, frequency: 'weekly', dayOfWeek: 1, time: '07:30' } });
  assert.equal(r.value.schedule.hour, 7); assert.equal(r.value.schedule.periodDays, 30); assert.equal(r.value.sections[0].id, 's1'); assert.equal(r.warnings.length, 1);
});

test('toTemplate : rejets (cron, type inconnu, markdown livré)', () => {
  const base = { name: 'n', sections: [{ type: 'text-notes', config: { markdown: '' } }] };
  assert.throws(() => toTemplate({ ...base, schedule: { cron: '0 7 * * 1' } }), { code: 'cron_unsupported' });
  assert.throws(() => toTemplate({ ...base, sections: [{ type: 'incident_summary' }] }), { code: 'invalid_input' });
  assert.throws(() => toTemplate({ ...base, format: 'markdown', delivery: { notify: ['a-b'] } }), { code: 'format_not_deliverable' });
});

test('checkDeliveryIds : id et catégorie vérifiés', () => {
  const opts = [{ id: 'smtp-1', category: 'email' }, { id: 'drive-1', category: 'storage' }];
  checkDeliveryIds({ storage: ['drive-1'], notify: [], email: { instanceId: 'smtp-1', to: [] } }, opts);
  assert.throws(() => checkDeliveryIds({ storage: ['smtp-1'], notify: [] }, opts), { code: 'unknown_integration' });
});

test('createTemplate : licence, échec de génération sans annuler la création', async () => {
  const saved = [];
  const ctx = { instance: { id: 'r1' }, events: { emit() {} }, integrations: { list: async () => [] }, license: { hasFeature: () => true },
    db: { forInstance: () => ({ collection: () => ({ insertOne: async (d) => saved.push(d), findOne: async () => null }) }) }, logger: { warn() {} }, mcp: { callTool: async () => ({ found: false }) } };
  const out = await createTemplate({ name: 'R', sections: [{ type: 'text-notes', config: { markdown: 'a' } }], generateNow: true }, ctx);
  assert.equal(saved.length, 1); assert.ok(out.templateId); assert.equal(out.generation.ok, false);
  await assert.rejects(createTemplate({ name: 'R', sections: [{ type: 'text-notes' }] }, { ...ctx, license: { hasFeature: () => false } }), { code: 'LICENSE_FEATURE_REQUIRED' });
});
