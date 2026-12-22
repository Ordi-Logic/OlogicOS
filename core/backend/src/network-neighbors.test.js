// Voisins LLDP / CDP : parseurs multi-constructeurs, fusion + classification, repli SNMP, exclusion des uplinks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../../../modules-pro/network-devices/backend/drivers/common.js';
import { mergeNeighbors, classifyDeviceType, capTokens, uplinkPorts, countNeighbors } from '../../../modules-pro/network-devices/backend/neighbors.js';
import { buildSnmpNeighbors } from '../../../modules-pro/network-devices/backend/snmp.js';
import { resolveEndpoints } from '../../../modules-pro/network-devices/backend/endpoints.js';
import { neighborFeatures } from '../../../modules-pro/network-devices/backend/drivers/index.js';
import { driverFor } from '../../../modules-pro/network-devices/backend/drivers/index.js';

const IOS_LLDP = `------------------------------------------------
Local Intf: Gi1/0/48
Chassis id: 0011.2233.4455
Port id: Gi0/0/0
Port Description: GigabitEthernet0/0/0
System Name: C1101-4P.ordi-logic.ca

System Description: 
Cisco IOS Software [Bengaluru], ISR Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.6.4
Time remaining: 101 seconds
System Capabilities: B,R
Enabled Capabilities: B,R
Management Addresses:
    IP: 10.0.0.1
Auto Negotiation - supported, enabled
Vlan ID: 1

------------------------------------------------
Local Intf: Gi1/0/12
Chassis id: aabb.ccdd.ee01
Port id: eth0
System Name: pve1

System Description: 
Debian GNU/Linux 12 Proxmox VE lldpd 1.0.16
Time remaining: 90 seconds
System Capabilities: B,W,R,S
Enabled Capabilities: S
Management Addresses:
    IP: 10.0.0.50

Total entries displayed: 2
`;
const IOS_CDP = `-------------------------
Device ID: C1101-4P.ordi-logic.ca
Entry address(es): 
  IP address: 10.0.0.1
Platform: cisco C1101-4P,  Capabilities: Router Switch IGMP 
Interface: GigabitEthernet1/0/48,  Port ID (outgoing port): GigabitEthernet0/0/0
Holdtime : 150 sec

Version :
Cisco IOS Software [Bengaluru], ISR Software, Version 17.6.4

advertisement version: 2
Native VLAN: 1
Duplex: full
Power drawn: 0.000 Watts
-------------------------
Device ID: AP3802i-Bureau
Entry address(es): 
  IP address: 10.0.0.60
Platform: cisco AIR-AP3802I-A-K9,  Capabilities: Trans-Bridge Source-Route-Bridge IGMP 
Interface: GigabitEthernet1/0/20,  Port ID (outgoing port): GigabitEthernet0
Version :
Cisco AP Software, 8.10

Native VLAN: 10
Power drawn: 15.400 Watts
`;
const SBX_LLDP = `Port: gi1/0/48
Device ID: 00:11:22:33:44:55
Port ID: gi1/0/2
Capabilities: Bridge, Router
System Name: sw2
System description: Cisco SG350X
Management address: 10.0.0.2 (IPv4)

Port: gi1/0/5
Device ID: aa:bb:cc:dd:ee:02
Port ID: eth0
Capabilities: WLAN Access Point
System Name: ap-salon
`;
const OMADA = `LLDP neighbor-information of port 49:
  Neighbor index        : 1
  Chassis ID type       : MAC address
  Chassis ID            : 00-11-22-33-44-55
  Port ID type          : Interface name
  Port ID               : Gi1/0/1
  System name           : core-sw
  System description    : Cisco IOS
  System capabilities supported : Bridge,Router
  System capabilities enabled   : Bridge,Router
  Management address    : 10.0.0.3
`;

test('capTokens : lettres IOS / SBX et mots CDP', () => {
  assert.deepEqual(capTokens('B,R'), ['router', 'bridge']);
  assert.deepEqual(capTokens('Router Switch IGMP'), ['router', 'bridge']);
  assert.deepEqual(capTokens('WLAN Access Point'), ['wlan-ap']);
  assert.deepEqual(capTokens(''), []);
});

test('parseurs IOS LLDP / CDP détaillés', () => {
  const l = P.parseLldpDetail(IOS_LLDP);
  assert.equal(l.length, 2);
  assert.deepEqual([l[0].localPort, l[0].remoteChassisId, l[0].remotePortId, l[0].remoteName, l[0].remoteIp, l[0].vlanId], ['gi1/0/48', '00:11:22:33:44:55', 'Gi0/0/0', 'C1101-4P.ordi-logic.ca', '10.0.0.1', 1]);
  assert.match(l[0].systemDescription, /ISR Software/); assert.deepEqual(l[0].capabilities, ['router', 'bridge']);
  assert.deepEqual(l[1].capabilities, ['station']);
  const c = P.parseCdpDetail(IOS_CDP);
  assert.equal(c.length, 2);
  assert.deepEqual([c[1].localPort, c[1].remoteName, c[1].remotePortId, c[1].remoteIp, c[1].platform, c[1].nativeVlan, c[1].powerDrawnWatts], ['gi1/0/20', 'AP3802i-Bureau', 'GigabitEthernet0', '10.0.0.60', 'Cisco AIR-AP3802I-A-K9', 10, 15.4]);
  assert.deepEqual(P.parseLldpDetail('garbage'), []); assert.deepEqual(P.parseCdpDetail(null), []);
});

test('parseurs SG350X et Omada', () => {
  const s = P.parseSbxLldp(SBX_LLDP);
  assert.deepEqual(s.map((n) => [n.localPort, n.remoteName, n.remoteIp, n.capabilities.join()]), [['gi1/0/48', 'sw2', '10.0.0.2', 'router,bridge'], ['gi1/0/5', 'ap-salon', null, 'wlan-ap']]);
  const table = P.parseSbxLldp('  Port       Device ID          Port ID          System Name    Capabilities  TTL\n---------  -----------------  ---------------  --------------  ------------  -----\ngi1/0/1    00:11:22:33:44:55  gi1/0/2          sw2            B, R          110\n');
  assert.deepEqual([table[0].localPort, table[0].remoteName, table[0].capabilities], ['gi1/0/1', 'sw2', ['router', 'bridge']]);
  const o = P.parseOmadaLldp(OMADA);
  assert.deepEqual([o[0].localPort, o[0].remoteChassisId, o[0].remotePortId, o[0].remoteName, o[0].remoteIp], ['gi1/0/49', '00:11:22:33:44:55', 'Gi1/0/1', 'core-sw', '10.0.0.3']);
});

test('fusion LLDP + CDP : un enregistrement par voisin, type normalisé, protocoles', () => {
  const m = mergeNeighbors({ lldp: P.parseLldpDetail(IOS_LLDP), cdp: P.parseCdpDetail(IOS_CDP) });
  assert.equal(m.length, 3);
  const r = m.find((n) => n.localPort === 'gi1/0/48');
  assert.deepEqual([r.remoteDeviceName, r.remotePort, r.remoteIp, r.remoteChassisId, r.deviceType, r.protocols, r.platform], ['C1101-4P.ordi-logic.ca', 'GigabitEthernet0/0/0', '10.0.0.1', '00:11:22:33:44:55', 'router', ['LLDP', 'CDP'], 'Cisco C1101-4P']);
  const ap = m.find((n) => n.localPort === 'gi1/0/20');
  assert.deepEqual([ap.deviceType, ap.protocols, ap.nativeVlan, ap.powerDrawnWatts], ['ap', ['CDP'], 10, 15.4]);
  assert.equal(m.find((n) => n.localPort === 'gi1/0/12').deviceType, 'server'); // lldpd / Proxmox
  assert.deepEqual(countNeighbors(m), { count: 3, lldp: 2, cdp: 2 });
  assert.deepEqual([...uplinkPorts(m)], ['gi1/0/48']);
});

test('fusion : nom CDP ≠ nom LLDP sur un port à voisin unique ; deux voisins distincts restent séparés', () => {
  const one = mergeNeighbors({ lldp: [{ proto: 'lldp', localPort: 'Gi1/0/1', remoteChassisId: 'aa:bb:cc:dd:ee:ff', remoteName: 'sw-core', remotePortId: 'Gi0/1', capabilities: ['bridge'] }], cdp: [{ proto: 'cdp', localPort: 'Gi1/0/1', remoteName: 'FOC1234ABCD', remotePortId: 'GigabitEthernet0/1', remoteIp: '10.0.0.9', platform: 'cisco WS-C3850' }] });
  assert.equal(one.length, 1); assert.deepEqual([one[0].remoteDeviceName, one[0].remoteIp, one[0].protocols, one[0].deviceType], ['sw-core', '10.0.0.9', ['LLDP', 'CDP'], 'switch']);
  const two = mergeNeighbors({ lldp: [{ proto: 'lldp', localPort: 'gi1/0/3', remoteName: 'phone', remoteIp: '10.0.0.5', capabilities: ['phone'] }, { proto: 'lldp', localPort: 'gi1/0/3', remoteName: 'pc', remoteIp: '10.0.0.6', capabilities: ['station'] }] });
  assert.equal(two.length, 2);
  const conflict = mergeNeighbors({ lldp: [{ proto: 'lldp', localPort: 'gi1/0/3', remoteName: 'a', remoteIp: '10.0.0.5' }], cdp: [{ proto: 'cdp', localPort: 'gi1/0/3', remoteName: 'b', remoteIp: '10.0.0.6' }] });
  assert.equal(conflict.length, 2);
});

test('classification : AP Cisco, téléphone, L3 switch vs routeur', () => {
  assert.equal(classifyDeviceType({ platform: 'Cisco AIR-AP2802I', capabilities: ['bridge'] }), 'ap');
  assert.equal(classifyDeviceType({ capabilities: ['phone', 'bridge'] }), 'phone');
  assert.equal(classifyDeviceType({ platform: 'cisco WS-C3650-24PS', capabilities: ['router', 'bridge'] }), 'switch');
  assert.equal(classifyDeviceType({ platform: 'Cisco C1101-4P', capabilities: ['router', 'bridge'] }), 'router');
  assert.equal(classifyDeviceType({}), 'unknown');
});

const hex = (...b) => `0x${Buffer.from(b).toString('hex')}`;
test('repli SNMP : LLDP-MIB (+ IP de gestion) et CISCO-CDP-MIB', () => {
  const L = '1.0.8802.1.1.2.1';
  const cols = {
    lldpLocPortId: [{ oid: `${L}.3.7.1.3.49`, value: 'gi1/0/48' }],
    lldpChassis: [{ oid: `${L}.4.1.1.5.0.49.1`, value: hex(0, 0x11, 0x22, 0x33, 0x44, 0x55) }],
    lldpPortId: [{ oid: `${L}.4.1.1.7.0.49.1`, value: 'Gi0/0/0' }],
    lldpSysName: [{ oid: `${L}.4.1.1.9.0.49.1`, value: 'C1101' }],
    lldpSysDesc: [{ oid: `${L}.4.1.1.10.0.49.1`, value: 'Cisco IOS ISR' }],
    lldpCap: [{ oid: `${L}.4.1.1.12.0.49.1`, value: hex(0x28) }], // bridge + router
    lldpMan: [{ oid: `${L}.4.2.1.3.0.49.1.1.4.10.0.0.1`, value: 2 }],
    cdpDeviceId: [{ oid: '1.3.6.1.4.1.9.9.23.1.2.1.1.6.49.1', value: 'AP3802i' }],
    cdpDevicePort: [{ oid: '1.3.6.1.4.1.9.9.23.1.2.1.1.7.49.1', value: 'GigabitEthernet0' }],
    cdpAddr: [{ oid: '1.3.6.1.4.1.9.9.23.1.2.1.1.4.49.1', value: hex(10, 0, 0, 60) }],
    cdpPlatform: [{ oid: '1.3.6.1.4.1.9.9.23.1.2.1.1.8.49.1', value: 'cisco AIR-AP3802I-A-K9' }],
    cdpCaps: [{ oid: '1.3.6.1.4.1.9.9.23.1.2.1.1.9.49.1', value: hex(0, 0, 0, 0x02) }],
    cdpNativeVlan: [{ oid: '1.3.6.1.4.1.9.9.23.1.2.1.1.11.49.1', value: 10 }],
    cdpPower: [{ oid: '1.3.6.1.4.1.9.9.23.1.2.1.1.15.49.1', value: 15400 }],
  };
  const r = buildSnmpNeighbors(cols, new Map([['49', 'gi1/0/48']]));
  assert.ok(r.lldpSupported && r.cdpSupported);
  assert.deepEqual([r.lldp[0].localPort, r.lldp[0].remoteChassisId, r.lldp[0].remotePortId, r.lldp[0].remoteName, r.lldp[0].remoteIp, r.lldp[0].capabilities], ['gi1/0/48', '00:11:22:33:44:55', 'Gi0/0/0', 'C1101', '10.0.0.1', ['router', 'bridge']]);
  assert.deepEqual([r.cdp[0].remoteName, r.cdp[0].remoteIp, r.cdp[0].platform, r.cdp[0].nativeVlan, r.cdp[0].powerDrawnWatts], ['AP3802i', '10.0.0.60', 'cisco AIR-AP3802I-A-K9', 10, 15.4]);
  const m = mergeNeighbors({ snmp: [...r.lldp, ...r.cdp] });
  assert.deepEqual(m.map((n) => [n.localPort, n.deviceType]).sort(), [['gi1/0/48', 'ap'], ['gi1/0/48', 'router']]);
  assert.deepEqual(buildSnmpNeighbors({}, new Map()), { lldp: [], cdp: [], lldpSupported: false, cdpSupported: false });
});

test('capacités candidates par pilote', () => {
  const cap = (id, snmp) => neighborFeatures({ capabilities: { supportsSnmp: snmp } }, driverFor(id));
  assert.deepEqual(cap('cisco-ios', false), { lldp: true, cdp: true, snmp: false });
  assert.deepEqual(cap('omada-cli', false), { lldp: true, cdp: false, snmp: false });
  assert.deepEqual(cap('snmp-generic', true), { lldp: true, cdp: true, snmp: true });
});

test('corrélation : un port avec voisin switch/routeur est un uplink, même avec peu de MAC', () => {
  const neighbors = mergeNeighbors({ lldp: P.parseLldpDetail(IOS_LLDP), cdp: P.parseCdpDetail(IOS_CDP) });
  const r = resolveEndpoints({
    macs: [{ mac: 'aa:aa:aa:aa:aa:01', vlan: 10, port: 'gi1/0/48', type: 'dynamic' }, { mac: 'aa:aa:aa:aa:aa:02', vlan: 10, port: 'gi1/0/20', type: 'dynamic' }],
    neighbors, ports: [{ name: 'gi1/0/48', role: 'access' }, { name: 'gi1/0/20', role: 'access' }],
  });
  assert.deepEqual(r.excludedPorts, ['gi1/0/48']); // l'AP (1 MAC) n'est pas exclu
  assert.deepEqual(r.uplinkPorts.map((u) => [u.port, u.neighbor, u.remotePort, u.deviceType]), [['gi1/0/48', 'C1101-4P.ordi-logic.ca', 'GigabitEthernet0/0/0', 'router']]);
  assert.equal(r.endpoints.find((e) => e.port === 'gi1/0/20').neighbor, 'AP3802i-Bureau');
});

import { tracePhysicalPath } from '../../../modules-pro/network-devices/backend/path.js';
test('chemin physique : hôte → switch d\'accès → switch cœur → routeur (liens LLDP/CDP, anti-boucle)', () => {
  const nb = (localPort, name, remotePort, type, ip) => ({ localPort, remoteDeviceName: name, remotePort, remoteIp: ip, deviceType: type, protocols: ['LLDP'] });
  const nets = [
    { instanceId: 'a', net: { deviceName: 'sw-access', vendorModel: 'Cisco SG350X', identity: { name: 'sw-access', host: '10.0.0.11', deviceType: 'switch' }, neighbors: [nb('gi1/0/48', 'sw-core.lan', 'gi1/0/1', 'switch', '10.0.0.2')] } },
    { instanceId: 'c', net: { deviceName: 'sw-core', vendorModel: 'Cisco C3650', identity: { name: 'sw-core', host: '10.0.0.2', deviceType: 'l3-switch' }, neighbors: [nb('gi1/0/1', 'sw-access', 'gi1/0/48', 'switch', '10.0.0.11'), nb('gi1/0/24', 'C1101-4P', 'Gi0/0/0', 'router', '10.0.0.1'), nb('gi1/0/10', 'sw-access', 'gi1/0/47', 'switch')] } },
  ];
  const r = tracePhysicalPath(nets, { instanceId: 'a', port: 'gi1/0/14', vlan: 10, ip: '10.0.10.20', mac: 'aa:bb:cc:dd:ee:ff', hostname: 'vm-web' });
  assert.equal(r.complete, true);
  assert.deepEqual(r.hops.map((h) => h.device ?? h.kind), ['endpoint', 'sw-access', 'sw-core', 'C1101-4P']);
  assert.deepEqual([r.hops[1].inPort, r.hops[1].outPort, r.hops[1].vlan, r.hops[2].inPort, r.hops[2].outPort, r.hops[3].inPort, r.hops[3].monitored], ['gi1/0/14', 'gi1/0/48', 10, 'gi1/0/1', 'gi1/0/24', 'Gi0/0/0', false]);
  assert.equal(r.links.length, 3);
  const noRouter = tracePhysicalPath([nets[0]], { instanceId: 'a', port: 'gi1/0/14' });
  assert.equal(noRouter.complete, false); // aucun routeur joignable : chemin partiel, sans boucle
});
