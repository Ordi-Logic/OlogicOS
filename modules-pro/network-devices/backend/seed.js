// Profils matériels fournis (seed idempotent, `builtin: true`, non modifiables : clonez pour adapter).
const caps = (o = {}) => ({
  supportsSshCli: true, supportsTelnet: true, supportsSnmp: true, supportsPoe: false, poeBudgetWatts: 0, supportsVlanConfig: true,
  supportsSaveConfig: true, supportsRoutingTable: false, supportsTunnels: false, supportsNat: false, ...o,
});
const grp = (id, label, role, media, prefix, from, to, extra = {}) => ({ id, label, role, media, ...(extra.rows ? { rows: extra.rows } : {}), ports: { prefix, from, to, poe: extra.poe === true } });

export const SEED_MODELS = [
  {
    modelId: 'cisco-c2960x-48fps-l', vendor: 'Cisco', modelName: 'C2960X-48FPS-L', deviceType: 'switch', osFamily: 'cisco-ios',
    capabilities: caps({ supportsPoe: true, poeBudgetWatts: 740 }),
    layout: { groups: [grp('access', 'Gi1/0/1-48', 'access', 'rj45', 'Gi1/0/', 1, 48, { poe: true, rows: 2 }), grp('uplink', 'Te1/0/1-4', 'uplink', 'sfp+', 'Te1/0/', 1, 4)] },
  },
  {
    modelId: 'cisco-c3650-24ps-l', vendor: 'Cisco', modelName: 'C3650-24PS-L', deviceType: 'l3-switch', osFamily: 'cisco-ios',
    capabilities: caps({ supportsPoe: true, poeBudgetWatts: 390, supportsRoutingTable: true }),
    layout: { groups: [grp('access', 'Gi1/0/1-24', 'access', 'rj45', 'Gi1/0/', 1, 24, { poe: true, rows: 2 }), grp('uplink', 'Te1/1/1-4', 'uplink', 'sfp+', 'Te1/1/', 1, 4)] },
  },
  {
    modelId: 'cisco-sg350x-48p', vendor: 'Cisco', modelName: 'SG350X-48P', deviceType: 'l3-switch', osFamily: 'cisco-sxb-cli',
    capabilities: caps({ supportsPoe: true, poeBudgetWatts: 382, supportsRoutingTable: true }),
    layout: { groups: [grp('access', 'gi1/0/1-48', 'access', 'rj45', 'gi1/0/', 1, 48, { poe: true, rows: 2 }), grp('uplink', 'te1/0/1-4', 'uplink', 'sfp+', 'te1/0/', 1, 4)] },
  },
  {
    modelId: 'cisco-sg300-28', vendor: 'Cisco', modelName: 'SG300-28', deviceType: 'switch', osFamily: 'cisco-sxb-cli',
    capabilities: caps(),
    layout: { groups: [grp('access', 'gi1-24', 'access', 'rj45', 'gi', 1, 24, { rows: 2 }), grp('combo', 'gi25-26 (combo)', 'combo', 'combo', 'gi', 25, 26), grp('uplink', 'gi27-28 (SFP)', 'uplink', 'sfp', 'gi', 27, 28)] },
  },
  {
    modelId: 'cisco-c1101-4p', vendor: 'Cisco', modelName: 'C1101-4P', deviceType: 'router', osFamily: 'cisco-ios',
    capabilities: caps({ supportsRoutingTable: true, supportsTunnels: true, supportsNat: true }),
    layout: { groups: [grp('wan', 'Gi0/0/0 (WAN)', 'wan-routed', 'rj45', 'Gi0/0/', 0, 0), grp('lan', 'Gi0/1/0-3 (LAN)', 'access', 'rj45', 'Gi0/1/', 0, 3)] },
  },
  {
    modelId: 'tplink-omada-sg3452', vendor: 'TP-Link', modelName: 'Omada SG3452', deviceType: 'switch', osFamily: 'omada-cli',
    capabilities: caps(),
    layout: { groups: [grp('access', 'Gi1/0/1-48', 'access', 'rj45', 'Gi1/0/', 1, 48, { rows: 2 }), grp('uplink', 'Gi1/0/49-52 (SFP)', 'uplink', 'sfp', 'Gi1/0/', 49, 52)] },
  },
  {
    modelId: 'generic-snmp', vendor: 'Generic', modelName: 'SNMP', deviceType: 'switch', osFamily: 'snmp-generic',
    capabilities: caps({ supportsSshCli: false, supportsTelnet: false, supportsVlanConfig: false, supportsSaveConfig: false }),
    layout: { groups: [] }, // ports découverts via IF-MIB
  },
].map((m) => ({ ...m, builtin: true, snmp: { oids: {} }, commands: {} }));
