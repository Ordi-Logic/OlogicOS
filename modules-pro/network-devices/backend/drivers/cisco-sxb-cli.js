import * as P from './common.js';
import * as D from './dhcp.js';

// Cisco Small Business (SG300 / SG350X). NB : sur SSH, le CLI redemande souvent « User Name: / Password: ».
export default {
  id: 'cisco-sxb-cli',
  prompt: /(?:^|[\r\n])[^\s\r\n]*(?:\([\w\-/. ]+\))?[>#]\s*$/,
  pager: /More:\s*<space>/i,
  loginPrompt: /User ?Name:\s*$/i,
  enable: true,
  init: ['terminal datadump'],
  config: { enter: 'configure terminal', exit: 'end', iface: 'interface {iface}' },
  cmd: {
    status: 'show interfaces status', poe: 'show power inline', vlans: 'show vlan', mac: 'show mac address-table', ipBrief: 'show ip interface',
    routes4: 'show ip route', routes6: 'show ipv6 route', runningConfig: 'show running-config',
    lldp: 'show lldp neighbors detailed', cdp: 'show cdp neighbors detail', // voisins : syntaxes NON VALIDÉES sur matériel réel (SG350X)
    arp: 'show arp', dhcpConfig: 'show running-config', dhcpBindings: 'show ip dhcp binding', dhcpConflicts: 'show ip dhcp conflict',
  },
  actions: {
    shutdown: ['shutdown'], noShutdown: ['no shutdown'], setVlan: ['switchport mode access', 'switchport access vlan {vlan}'],
    poeOff: ['power inline never'], poeAuto: ['power inline auto'],
  },
  // DHCP SBX : syntaxes d'écriture NON VALIDÉES sur matériel réel (à confirmer sur SG350X avant usage en production).
  features: { dhcpServer: true, arpTable: true, macTable: true, dhcpReservations: true },
  dhcpActions: {
    clearBinding: { lines: ['clear ip dhcp binding {ip}'] },
    clearConflicts: { lines: ['clear ip dhcp conflict *'] },
    reserve: { pool: 'ip dhcp pool host RES-{pool}', lines: ['address {ip} {mask} hardware-address {mac}', 'client-name {pool}'] },
  },
  save: { command: 'copy running-config startup-config', confirm: { pattern: /\(Y\/N\)\s*\[?[YNyn]?\]?\s*\??\s*$/, answer: 'Y' } },
  needsRunningConfig: true, // shutdown / VLAN d'accès ne sont pas dans `show interfaces status`
  parse: {
    status: P.parseTokenStatus, poe: P.parsePoe, vlans: P.parseSbxVlans, mac: P.parseMacTable, ipBrief: P.parseIpBrief,
    routes4: P.parseRoutes4, routes6: P.parseRoutes6, lldp: P.parseSbxLldp, cdp: P.parseCdpDetail,
    arp: D.parseArp, dhcpConfig: D.parseDhcpConfig, dhcpBindings: D.parseDhcpBindings, dhcpConflicts: D.parseDhcpConflicts,
  },
};
