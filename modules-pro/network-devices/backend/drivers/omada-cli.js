import * as P from './common.js';

// TP-Link Omada (SG3452). Syntaxe : « interface gigabitEthernet 1/0/1 ». NON VALIDÉ sur matériel réel.
export default {
  id: 'omada-cli',
  prompt: /(?:^|[\r\n])[^\s\r\n]*(?:\([\w\-/. ]+\))?[>#]\s*$/,
  pager: /Press any key to continue|--More--/i,
  loginPrompt: /User ?Name:\s*$/i,
  enable: true,
  init: ['terminal length 0'],
  config: { enter: 'configure', exit: 'end', iface: 'interface gigabitEthernet {ifnum}' },
  cmd: { status: 'show interface status', vlans: 'show vlan brief', mac: 'show mac address-table', lldp: 'show lldp neighbor-information', runningConfig: 'show running-config' },
  actions: {
    shutdown: ['shutdown'], noShutdown: ['no shutdown'], setVlan: ['switchport general allowed vlan {vlan} untagged', 'switchport pvid {vlan}'],
    poeOff: [], poeAuto: [],
  },
  save: { command: 'copy running-config startup-config', confirm: null },
  features: { dhcpServer: false, arpTable: false, macTable: true, dhcpReservations: false }, // switch L2/L2+ : ni serveur DHCP ni ARP exploitables par CLI
  needsRunningConfig: true,
  parse: { status: P.parseTokenStatus, vlans: P.parseSbxVlans, mac: P.parseMacTable, lldp: P.parseOmadaLldp }, // CDP : non pris en charge par JetStream/Omada
};
