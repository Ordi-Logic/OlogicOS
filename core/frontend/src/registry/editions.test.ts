import { describe, expect, it } from 'vitest';
import { registry } from './index';

// Les modules sont répartis dans modules, modules-homelab, modules-pro, modules-enterprise : le registre les fusionne tous.
describe('registre multi-racines', () => {
  it('embarque les modules de chaque édition', () => {
    expect(registry.size).toBeGreaterThanOrEqual(43);
    for (const id of ['system-health', 'plex', 'windows']) expect(registry.has(id)).toBe(true); // core, homelab, pro
    expect(registry.has('template')).toBe(false);
  });
});
