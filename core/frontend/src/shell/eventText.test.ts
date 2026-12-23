import { beforeAll, describe, expect, it } from 'vitest';
import i18n, { addModuleLocale, setLanguage } from '../i18n';
import { describeEvent, fillTemplate } from './eventText';
import type { SystemEvent } from '../types';

const ev = (type: string, payload: Record<string, unknown>, extra: Partial<SystemEvent> = {}): SystemEvent =>
  ({ id: '1', ts: '', type, severity: 'info', moduleId: type.split('.')[0]!, instanceId: '6b22b3d8aaaa', payload, ...extra });
const say = (e: SystemEvent, name: string | null = null) => describeEvent(e, i18n.t, name);

const modules = import.meta.glob<{ default: Record<string, unknown> }>('../../../../modules*/*/locales/*.json', { eager: true });
const locales = Object.entries(modules).map(([path, m]) => {
  const [, id, lng] = /modules[^/]*\/([^/]+)\/locales\/(\w+)\.json$/.exec(path)!;
  return { id: id!, lng: lng as 'fr' | 'en', bundle: m.default };
}).filter((l) => l.id !== '_template');

// Les phrases vérifiées viennent des locales de proxmox-ve (édition homelab).
describe.skipIf(!Object.keys(modules).some((k) => k.includes('/proxmox-ve/')))('describeEvent', () => {
  beforeAll(async () => {
    for (const l of locales) addModuleLocale(l.id, l.lng, l.bundle);
    await setLanguage('fr');
  });

  it('nomme le service en échec et l’instance', () => {
    expect(say(ev('linux-host-monitor.service-failed', { unit: 'nginx.service' }), 'Telus SFTP03')).toBe('Service en échec : nginx.service (Telus SFTP03)');
  });
  it('sans instance connue : module et id tronqué', () => {
    expect(say(ev('linux-host-monitor.service-failed', { unit: 'nginx.service' }))).toBe('Service en échec : nginx.service (linux-host-monitor · 6b22b3d8)');
  });
  it('gabarit incomplet : essaie le suivant, puis les champs génériques', () => {
    expect(fillTemplate(['{{name}} sur {{node}}', '{{vmid}}'], { vmid: 105 })).toBe('105');
    expect(fillTemplate('{{absent}}', {})).toBeNull();
    expect(say(ev('x.inconnu', { entity: { name: 'db01' } }), 'srv')).toBe('x.inconnu : db01 (srv)');
    expect(say(ev('x.inconnu', {}), 'srv')).toBe('x.inconnu (srv)');
  });
  it('action : verbe extrait de la cible, résultat et auteur', () => {
    expect(say(ev('proxmox-ve.action', { action: 'power', target: 'qemu/105:start', result: 'ok', by: 'u1' }, { actor: 'marie@example.test' }), 'PVE01'))
      .toBe('Démarrage de qemu/105 : réussi (PVE01) · par marie@example.test');
  });
  it('action MCP en échec', () => {
    expect(say(ev('linux-host-monitor.action', { action: 'service', target: 'nginx.service:restart', result: 'TIMEOUT', by: 'mcp' }), 'web01'))
      .toBe('Redémarrage du service nginx.service : échec (TIMEOUT) (web01) · via MCP / Co-Pilote');
    expect(say(ev('proxmox-ve.action', { action: 'mcp.updates.install', target: 'pve1', result: 'ok' }), 'PVE01'))
      .toBe('Installation des mises à jour sur pve1 : réussi (PVE01) · via MCP / Co-Pilote');
  });
  it('action inconnue : code brut et cible', () => {
    expect(say(ev('proxmox-ve.action', { action: 'nouveau', target: 'abc', result: 'ok' }), 'PVE01')).toBe('nouveau — abc : réussi (PVE01)');
  });
  it('cible contenant $ : insérée telle quelle', () => {
    expect(say(ev('proxmox-ve.action', { action: 'updates.install', target: "pve$&1", result: 'ok' }), 'P')).toBe('Installation des mises à jour sur pve$&1 : réussi (P)');
  });
  it('en anglais', async () => {
    await setLanguage('en');
    expect(say(ev('linux-host-monitor.disk-high', { mount: '/', pct: 94, thresholdPct: 85 }), 'web01')).toBe('Filesystem almost full: / at 94% (threshold 85%) (web01)');
    await setLanguage('fr');
  });
});

describe('locales des modules', () => {
  const ids = [...new Set(locales.map((l) => l.id))];
  it.each(ids)('%s : mêmes clés eventDetails / eventActions en FR et EN', (id) => {
    for (const key of ['eventDetails', 'eventActions']) {
      const keys = (lng: string) => Object.keys((locales.find((l) => l.id === id && l.lng === lng)?.bundle[key] ?? {}) as object).sort();
      expect(keys('fr')).toEqual(keys('en'));
    }
  });
});
