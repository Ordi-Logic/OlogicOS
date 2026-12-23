// Tout outil MCP déclare son niveau de risque : un oubli ne doit pas donner une écriture sans approbation humaine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { semanticErrors } from './index.js';
import { moduleUrl, hasModule } from '../test-module-paths.js';

const errorsFor = (flags) => semanticErrors({ id: 'demo', instanceConfig: { schema: [] }, mcp: { tools: [{ name: 'demo_act', handler: 'act', description: 'x', ...flags }] } }, 'demo').filter((e) => /demo_act/.test(e) && /destructive/.test(e));

test('manifeste : outil ni readOnly ni destructive refusé', () => {
  assert.equal(errorsFor({}).length, 1);
  assert.equal(errorsFor({ readOnly: false }).length, 1);
  for (const ok of [{ readOnly: true }, { destructive: true }, { destructive: false }]) assert.deepEqual(errorsFor(ok), []);
});

const mustApprove = {
  opnsense: ['opnsense_toggle_firewall_rule'], 'server-oob': ['server_oob_set_fan_speed'], 'network-devices': ['network_devices_save_config'],
  'cisco-mobility-express': ['cisco_mobility_express_toggle_wlan'], 'automation-engine': ['automation_engine_toggle_rule'],
  'adguard-home': ['adguard_home_manage_dns_rewrite', 'adguard_home_toggle_custom_rule'], qbittorrent: ['qbittorrent_add_magnet'],
};
test('outils sensibles : approbation humaine exigée', () => {
  for (const [id, names] of Object.entries(mustApprove).filter(([m]) => hasModule(m))) {
    const { mcp } = JSON.parse(readFileSync(moduleUrl(id, 'module.json'), 'utf8'));
    for (const n of names) assert.equal(mcp.tools.find((t) => t.name === n)?.destructive, true, n);
  }
});
