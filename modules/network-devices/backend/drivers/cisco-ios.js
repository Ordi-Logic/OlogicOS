import * as P from './common.js';

export default {
  id: 'cisco-ios',
  prompt: /(?:^|[\r\n])[^\s\r\n]*(?:\([\w\-/. ]+\))?[>#]\s*$/,
  pager: /--More--/,
  enable: true,
  init: ['terminal length 0', 'terminal width 0'],
  config: { enter: 'configure terminal', exit: 'end', iface: 'interface {iface}' },
  cmd: {
    status: 'show interfaces status', poe: 'show power inline', vlans: 'show vlan brief', mac: 'show mac address-table', ipBrief: 'show ip interface brief',
    ip6Brief: 'show ipv6 interface brief', routes4: 'show ip route', routes6: 'show ipv6 route', nat: 'show ip nat statistics',
    lldp: 'show lldp neighbors detail', cdp: 'show cdp neighbors detail', tunnel: 'show interfaces {tunnel}', runningConfig: 'show running-config', cpu: 'show processes cpu | include CPU',
  },
  actions: {
    shutdown: ['shutdown'], noShutdown: ['no shutdown'], setVlan: ['switchport mode access', 'switchport access vlan {vlan}'],
    poeOff: ['power inline never'], poeAuto: ['power inline auto'],
  },
  save: { command: 'write memory', confirm: null },
  parse: {
    status: P.parseIosStatus, poe: P.parsePoe, vlans: P.parseIosVlans, mac: P.parseMacTable, ipBrief: P.parseIpBrief, ip6Brief: P.parseIp6Brief,
    routes4: P.parseRoutes4, routes6: P.parseRoutes6, nat: P.parseNat, tunnel: P.parseTunnel, lldp: P.parseLldpDetail, cdp: P.parseCdpDetail,
  },
};
