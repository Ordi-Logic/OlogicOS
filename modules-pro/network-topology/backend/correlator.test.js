import test from 'node:test';
import assert from 'node:assert/strict';
import { correlate } from './correlator.js';
import { tracePath, neighbors, summarize, filterGraph, resolveNode } from './graph.js';

const S = (moduleId, instanceId = '1') => ({ moduleId, instanceId, label: moduleId });
const facts = () => [
  { source: S('opnsense'), priority: 60, devices: [{ key: 'fw', role: 'gateway', name: 'fw', macs: ['aa:00:00:00:00:01'], ips: ['10.0.0.1'], status: 'up' }], ports: [], arp: [{ ip: '10.0.0.50', mac: 'aa:00:00:00:00:50' }] },
  { source: S('network-devices', 'sw1'), priority: 70,
    devices: [{ key: 'sw', role: 'switch', name: 'core', macs: ['aa:00:00:00:00:02'], ips: ['10.0.0.2'], status: 'up' }],
    ports: [
      { deviceKey: 'sw', name: 'Gi1/0/1', speedMbps: 1000, status: 'up', mode: 'trunk', allowedVlans: [10, 20], learnedMacs: ['aa:00:00:00:00:01', 'aa:00:00:00:00:50', 'aa:00:00:00:00:03', 'aa:00:00:00:00:10'] },
      { deviceKey: 'sw', name: 'Gi1/0/12', speedMbps: 1000, status: 'up', mode: 'access', nativeVlan: 10, poeW: 9.5, learnedMacs: ['aa:00:00:00:00:03'] },
      { deviceKey: 'sw', name: 'Gi1/0/24', speedMbps: 10000, status: 'up', mode: 'access', nativeVlan: 20, learnedMacs: ['aa:00:00:00:00:10'] },
    ], neighbors: [] },
  { source: S('cisco-mobility-express'), priority: 60, devices: [{ key: 'ap1', role: 'wifi-ap', name: 'AP3802', macs: ['aa:00:00:00:00:03'], ips: ['10.0.0.3'], status: 'up' }], clients: [{ mac: 'bb:00:00:00:00:01', ip: '10.0.0.77', apName: 'AP3802', band: '5GHz', rssi: -55 }] },
  { source: S('proxmox-ve'), priority: 60, devices: [{ key: 'pve', role: 'hypervisor', name: 'pve1', macs: ['aa:00:00:00:00:10'], ips: ['10.0.0.10'], status: 'up' }], guests: [{ hostKey: 'pve', vmid: 100, type: 'qemu', name: 'vm100', macs: ['aa:00:00:00:01:00'], ips: ['10.0.0.100'], status: 'up' }] },
  { source: S('network-scanner'), priority: 10, devices: [{ key: 'h1', role: 'endpoint', name: '10.0.0.10', macs: ['AA-00-00-00-00-10'], ips: ['10.0.0.10'], status: 'up' }, { key: 'h2', role: 'iot', name: 'cam', macs: ['cc:00:00:00:00:01'], ips: ['10.0.0.200'], status: 'up' }] },
];

test('dédup scanner vs module dédié, VM enfant, AP sur port PoE, Wi-Fi', () => {
  const g = correlate(facts());
  assert.equal(g.nodes.filter((n) => n.macs.includes('aa:00:00:00:00:10')).length, 1);
  const pve = g.nodes.find((n) => n.name === 'pve1'); assert.equal(pve.role, 'hypervisor'); assert.equal(pve.children, 1);
  const ap = g.nodes.find((n) => n.role === 'wifi-ap');
  const apEdge = g.edges.find((e) => [e.a.node, e.b.node].includes(ap.key) && e.kind === 'poe');
  assert.ok(apEdge); assert.equal(apEdge.poeW, 9.5);
  assert.ok([apEdge.a.port, apEdge.b.port].includes('Gi1/0/12'));
  assert.ok(g.edges.some((e) => e.kind === 'wifi' && e.band === '5GHz'));
  assert.ok(g.edges.some((e) => e.kind === 'virtual'));
  const pveEdge = g.edges.find((e) => [e.a.node, e.b.node].includes(pve.key) && e.kind !== 'virtual');
  assert.equal(pveEdge.bandwidth, '10G');
});

test('chemin jusqu’à la passerelle, voisins, résumé, filtre VLAN', () => {
  const g = correlate(facts());
  const p = tracePath(g, resolveNode(g, 'vm100').node.key, null);
  assert.equal(p.hops.at(-1).role, 'gateway');
  const sw = g.nodes.find((n) => n.role === 'switch');
  assert.ok(neighbors(g, sw.key).length >= 2);
  assert.equal(summarize(g).roles.gateway, 1);
  const f = filterGraph(g, { vlan: 20 });
  assert.ok(f.edges.some((e) => e.dim) && f.edges.some((e) => !e.dim));
  assert.equal(resolveNode(g, 'nope').error, 'NODE_NOT_FOUND');
});

test('LLDP prime, doublon IP, liens manuels', () => {
  const fl = facts();
  fl[1].neighbors = [{ deviceKey: 'sw', localPort: 'Gi1/0/1', remoteChassisId: 'aa:00:00:00:00:01', remotePortId: 'igb0', proto: 'lldp' }];
  fl[4].devices.push({ key: 'dup', role: 'endpoint', name: 'dup', macs: ['dd:00:00:00:00:01'], ips: ['10.0.0.1'] });
  const g = correlate(fl, { manualNodes: [{ key: 'man:modem', label: 'Modem', role: 'gateway' }], manualEdges: [{ a: 'man:modem', b: g0(fl), kind: 'access' }] });
  const fw = g.edges.find((e) => e.confidence === 'high' && (e.a.port === 'igb0' || e.b.port === 'igb0'));
  assert.ok(fw);
  assert.ok(g.anomalies.some((a) => a.code === 'duplicate-ip'));
  assert.ok(g.edges.some((e) => e.manual));
});
function g0(fl) { return correlate(fl).nodes.find((n) => n.role === 'gateway').key; }

test('ARP : un équipement connu par son IP seule récupère sa MAC et se rattache au port', () => {
  const fl = facts();
  fl.push({ source: S('truenas'), priority: 60, devices: [{ key: 'nas', role: 'storage', name: 'nas', macs: [], ips: ['10.0.0.50'], status: 'up' }] });
  const g = correlate(fl);
  const nas = g.nodes.find((n) => n.name === 'nas');
  assert.deepEqual(nas.macs, ['aa:00:00:00:00:50']);
  assert.ok(g.edges.some((e) => [e.a.node, e.b.node].includes(nas.key)));
});

test('hôtes résolus (port d\'accès + hostname DHCP) : lien exact, nom, constructeur, nœud découvert, conflit DHCP', () => {
  const fl = facts();
  fl[1].hosts = [
    { deviceKey: 'sw', mac: 'aa:00:00:00:00:10', ip: '10.0.0.10', hostname: 'pve1.lan', vendor: 'Dell', port: 'Gi1/0/24', vlan: 20, speedMbps: 10000, dhcpType: 'manual' },
    { deviceKey: 'sw', mac: 'ee:00:00:00:00:01', ip: '10.0.0.150', hostname: 'cam-garage', vendor: 'Espressif', port: 'Gi1/0/7', vlan: 30, speedMbps: 100, poeW: 4.2, dhcpType: 'automatic' },
    { deviceKey: 'sw', mac: 'ee:00:00:00:00:02', ip: '10.0.0.151', hostname: null, port: null }, // vu seulement par DHCP : listé, pas de nœud
  ];
  fl[1].dhcpConflicts = [{ deviceKey: 'sw', ip: '10.0.0.9' }];
  const g = correlate(fl);
  const cam = g.nodes.find((n) => n.macs.includes('ee:00:00:00:00:01'));
  assert.ok(cam, 'hôte découvert créé');
  assert.deepEqual([cam.role, cam.name, cam.meta.discovered, cam.meta.vendor], ['endpoint', 'cam-garage', true, 'Espressif']);
  const e = g.edges.find((x) => [x.a.node, x.b.node].includes(cam.key));
  assert.deepEqual([e.attach.port, e.attach.vlan, e.kind, e.poeW, e.confidence], ['Gi1/0/7', 30, 'poe', 4.2, 'high']);
  assert.ok(e.vlans.includes(30));
  const pve = g.nodes.find((n) => n.name === 'pve1');
  assert.equal(pve.meta.dhcpType, 'manual');
  assert.equal(g.discovered.length, 3 - 1, 'hôtes inconnus de la carte listés (pve connu par MAC)');
  assert.ok(g.anomalies.some((a) => a.code === 'dhcp-conflict' && a.ip === '10.0.0.9'));
  // un hôte sans port ni lien exact n'écrase pas la corrélation par table MAC existante
  assert.ok(g.edges.some((x) => [x.a.node, x.b.node].includes(g.nodes.find((n) => n.role === 'wifi-ap').key) && x.kind === 'poe'));
});

test('hostname DHCP remplace un nom qui n\'est que l\'IP ; absence de `hosts` = comportement inchangé', () => {
  const fl = facts();
  fl[4].devices[0].name = '10.0.0.10';
  fl[1].hosts = [{ deviceKey: 'sw', mac: 'aa:00:00:00:00:10', ip: '10.0.0.10', hostname: 'pve-bis', port: 'Gi1/0/24', vlan: 20 }];
  const g = correlate(fl);
  assert.ok(g.nodes.some((n) => n.macs.includes('aa:00:00:00:00:10') && n.meta.hostname === 'pve-bis'));
  const base = correlate(facts());
  assert.deepEqual(base.discovered, []);
});

test('LLDP/CDP : lien bidirectionnel dédupliqué (ports aux deux extrémités, protocoles LLDP+CDP)', () => {
  const fl = facts();
  fl.push({ source: S('network-devices', 'rt'), priority: 70, devices: [{ key: 'rt', role: 'gateway', name: 'C1101', macs: ['aa:00:00:00:00:99'], ips: ['10.0.0.9'], status: 'up' }], ports: [{ deviceKey: 'rt', name: 'Gi0/0/0', speedMbps: 1000, status: 'up', mode: 'access' }],
    neighbors: [{ deviceKey: 'rt', proto: 'lldp', protocols: ['LLDP'], localPort: 'Gi0/0/0', remoteChassisId: 'aa:00:00:00:00:02', remotePortId: 'gi1/0/48', remoteName: 'core', deviceType: 'switch' }] });
  fl[1].neighbors = [{ deviceKey: 'sw', proto: 'lldp', protocols: ['LLDP', 'CDP'], localPort: 'Gi1/0/48', remoteChassisId: 'aa:00:00:00:00:99', remotePortId: 'GigabitEthernet0/0/0', remoteName: 'C1101.lan', deviceType: 'router', nativeVlan: 1 }];
  const g = correlate(fl);
  const sw = g.nodes.find((n) => n.name === 'core'); const rt = g.nodes.find((n) => n.name === 'C1101');
  const links = g.edges.filter((e) => [e.a.node, e.b.node].includes(sw.key) && [e.a.node, e.b.node].includes(rt.key));
  assert.equal(links.length, 1);
  const l = links[0]; const ports = new Map([[l.a.node, l.a.port], [l.b.node, l.b.port]]);
  assert.equal(ports.get(sw.key), 'Gi1/0/48'); assert.equal(ports.get(rt.key), 'GigabitEthernet0/0/0');
  assert.deepEqual(l.protocols, ['LLDP', 'CDP']); assert.equal(l.discovery, 'LLDP+CDP'); assert.equal(l.kind, 'trunk'); assert.equal(l.confidence, 'high');
});

test('voisin LLDP non supervisé : nœud découvert câblé au bon port, puis importé (manualNodes) sans doublon', () => {
  const fl = facts();
  fl[1].neighbors = [{ deviceKey: 'sw', proto: 'cdp', protocols: ['CDP'], localPort: 'Gi1/0/20', remoteChassisId: null, remotePortId: 'GigabitEthernet0', remoteName: 'AP3802i-Bureau', remoteIp: '10.0.0.60', platform: 'Cisco AIR-AP3802I-A-K9', deviceType: 'ap', poeW: 15.4 }];
  const g = correlate(fl);
  const ap = g.nodes.find((n) => n.name === 'AP3802i-Bureau');
  assert.deepEqual([ap.key, ap.role, ap.meta.discovered, ap.meta.importable, ap.model], ['nb:10.0.0.60', 'wifi-ap', true, true, 'Cisco AIR-AP3802I-A-K9']);
  const e = g.edges.find((x) => [x.a.node, x.b.node].includes(ap.key));
  assert.ok([e.a.port, e.b.port].includes('Gi1/0/20') && [e.a.port, e.b.port].includes('GigabitEthernet0')); assert.equal(e.poeW, 15.4); assert.deepEqual(e.protocols, ['CDP']);
  const imp = correlate(fl, { manualNodes: [{ key: 'man:nb:10.0.0.60', label: 'AP Bureau', role: 'wifi-ap' }] });
  assert.equal(imp.nodes.filter((n) => n.ips.includes('10.0.0.60')).length, 1);
  const n2 = imp.nodes.find((n) => n.key === 'man:nb:10.0.0.60');
  assert.deepEqual([n2.manual, n2.meta.imported, n2.meta.importable, n2.name], [true, true, false, 'AP Bureau']);
  assert.ok(imp.edges.some((x) => [x.a.node, x.b.node].includes('man:nb:10.0.0.60')));
});
