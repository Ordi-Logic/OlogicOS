import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransientWindow } from './transient.js';
import { createBus } from './bus.js';
import { isAlertable } from '../system/alert-recipients.js';
import { classify } from '../../../../modules/incident-center/backend/classify.js';

test('fenêtre transitoire : démarrage, mise à jour en cours puis délai de traîne', () => {
  let t = 0;
  const w = createTransientWindow({ startupGraceMs: 100, afterMs: 50, heldMs: 30, maxHoldMs: 1000, now: () => t });
  assert.equal(+w.until(), 100);
  t = 200; assert.equal(w.until(), null);
  w.hold('core'); assert.equal(+w.until(), 230);
  w.release('core'); assert.equal(+w.until(), 250);
  t = 300; w.release('inconnu'); assert.equal(w.until(), null);
  w.hold('sat:1'); t = 1300; assert.equal(w.until(), null); // jamais clôturée : abandonnée
});

test('le bus marque les alertes ; les avertissements ne notifient pas, le résultat de mise à jour passe', () => {
  const bus = createBus({ transient: createTransientWindow({ startupGraceMs: 60_000 }) });
  const warn = bus.emit({ type: 'core.job.failed', severity: 'warning' });
  assert.ok(warn.transientUntil);
  assert.equal(isAlertable(warn), false);
  const upd = bus.emit({ type: 'system.update.failed', severity: 'error' });
  assert.equal(upd.transientUntil, undefined);
  assert.equal(isAlertable(upd), true);
});

test('system-health : le rétablissement referme la règle « threshold »', () => {
  assert.equal(classify({ type: 'system-health.recovered' }).ruleKey, classify({ type: 'system-health.threshold', severity: 'warning' }).ruleKey);
});
