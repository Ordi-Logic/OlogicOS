// Source de faits déterministe pour l'E2E de network-topology : passerelle, switch, borne PoE, hyperviseur 10G (+VM), NAS, client Wi-Fi.
import { existsSync } from 'node:fs';
const M = (n) => `aa:00:00:00:00:${n}`;
const FACTS = {
  factsVersion: 1, priority: 70, ts: 0,
  devices: [
    { key: 'fw', role: 'gateway', name: 'fw-e2e', macs: [M('01')], ips: ['10.0.0.1'], status: 'up' },
    { key: 'sw', role: 'switch', name: 'core-sw', macs: [M('02')], ips: ['10.0.0.2'], status: 'up' },
    { key: 'ap', role: 'wifi-ap', name: 'ap-e2e', macs: [M('03')], ips: ['10.0.0.3'], status: 'up' },
    { key: 'pve', role: 'hypervisor', name: 'pve-e2e', macs: [M('10')], ips: ['10.0.0.10'], status: 'up' },
    { key: 'nas', role: 'storage', name: 'nas-e2e', macs: [M('09')], ips: ['10.0.0.9'], status: 'up' },
  ],
  ports: [
    { deviceKey: 'sw', name: 'Gi1/0/1', speedMbps: 1000, status: 'up', mode: 'trunk', allowedVlans: [10, 20], learnedMacs: [M('01')] },
    { deviceKey: 'sw', name: 'Gi1/0/5', speedMbps: 1000, status: 'up', mode: 'access', nativeVlan: 10, learnedMacs: [M('09')] },
    { deviceKey: 'sw', name: 'Gi1/0/12', speedMbps: 1000, status: 'up', mode: 'access', nativeVlan: 10, poeW: 9.5, learnedMacs: [M('03')] },
    { deviceKey: 'sw', name: 'Te1/0/24', speedMbps: 10000, status: 'up', mode: 'access', nativeVlan: 20, rxBps: 4e9, txBps: 1e9, learnedMacs: [M('10')] },
  ],
  guests: [{ hostKey: 'pve', vmid: 100, type: 'qemu', name: 'vm-e2e', macs: ['aa:00:00:00:01:00'], ips: ['10.0.0.100'], status: 'up' }],
  clients: [{ mac: 'bb:00:00:00:00:01', ip: '10.0.0.77', hostname: 'phone-e2e', apName: 'ap-e2e', band: '5GHz', rssi: -55 }],
};
// Le fichier `away.flag` (créé par un test E2E) simule le départ du téléphone Wi-Fi : plus de client vu → nœud « hors ligne ».
const AWAY = new URL('../away.flag', import.meta.url);
export async function register() { return { mcp: { facts: async () => (existsSync(AWAY) ? { ...FACTS, clients: [] } : FACTS) } }; }
