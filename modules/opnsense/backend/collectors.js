// Normalisation des réponses OPNsense (fonctions pures, testables avec des fixtures).
// Chaque collecteur est isolé : un endpoint absent (plugin, version) n'abat pas la collecte.
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const arr = (v) => (Array.isArray(v) ? v : []);
const round = (v, d = 1) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

export function parseUptime(text) {
  // "3 days, 02:03:04" | "02:03:04" | "1 day, 5 mins"
  if (typeof text === 'number') return text;
  const s = String(text ?? '');
  const d = /(\d+)\s*day/.exec(s); const hms = /(\d+):(\d+)(?::(\d+))?/.exec(s);
  if (!d && !hms) return null;
  return (d ? Number(d[1]) * 86400 : 0) + (hms ? Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3] ?? 0) : 0);
}

export function normSystem({ info, time, resources, disk, activity, temps, firmware }) {
  const sys = {};
  sys.name = info?.name ?? null;
  const ver = firmware?.product?.product_version ?? firmware?.product_version ?? arr(info?.versions)[0] ?? null;
  sys.version = ver ? String(ver).replace(/^OPNsense\s+/i, '').split(/\s+/)[0] : null;
  sys.uptimeSec = parseUptime(time?.uptime);
  sys.loadAvg = typeof time?.loadavg === 'string' ? time.loadavg.split(/[ ,]+/).map(num).filter((x) => x !== null) : [];
  // CPU : ligne « CPU: 1.2% user, ... 97.0% idle » de diagnostics/activity.
  const cpuLine = arr(activity?.headers).find((h) => /^CPU/i.test(h));
  const idle = cpuLine ? num(/([\d.]+)%\s*idle/i.exec(cpuLine)?.[1]) : null;
  sys.cpuPct = idle !== null ? round(100 - idle) : null;
  const m = resources?.memory;
  if (m) {
    const total = num(m.total); const used = num(m.used);
    sys.mem = total && used !== null ? { totalB: total, usedB: used, pct: round((used / total) * 100) } : null;
  }
  const root = arr(disk?.devices).find((d) => d.mountpoint === '/') ?? arr(disk?.devices)[0];
  sys.disk = root ? { mount: root.mountpoint, pct: num(String(root.used_pct ?? '').replace('%', '')) } : null;
  const t = arr(temps).map((x) => num(x.temperature)).filter((x) => x !== null);
  sys.tempC = t.length ? Math.max(...t) : null;
  sys.firmware = {
    status: firmware?.status ?? null,
    updates: num(firmware?.updates) ?? (arr(firmware?.upgrade_packages).length + arr(firmware?.new_packages).length),
    needsReboot: String(firmware?.needs_reboot ?? '0') === '1',
  };
  return sys;
}

const ips = (list) => arr(list).map((x) => (typeof x === 'string' ? x : x?.ipaddr)).filter(Boolean);

/** Cherche un compteur dans `st` en tolérant les variantes de clés (« bytes received », bytes_received, ibytes…). */
const pick = (st, ...names) => {
  const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
  const m = new Map(Object.entries(st ?? {}).map(([k, v]) => [norm(k), v]));
  for (const n of names) if (m.has(n)) { const v = num(m.get(n)); if (v !== null) return v; }
  return null;
};
const RX_B = ['bytesreceived', 'receivedbytes', 'bytesin', 'inbytes', 'ibytes', 'rxbytes', 'inputbytes'];
const TX_B = ['bytestransmitted', 'transmittedbytes', 'bytesout', 'outbytes', 'obytes', 'txbytes', 'outputbytes'];
const RX_P = ['packetsreceived', 'receivedpackets', 'packetsin', 'inpackets', 'ipackets', 'rxpackets', 'inputpackets'];
const TX_P = ['packetstransmitted', 'transmittedpackets', 'packetsout', 'outpackets', 'opackets', 'txpackets', 'outputpackets'];

/** `traffic` = réponse de diagnostics/traffic/interface ({ interfaces: { <id>: { device, 'bytes received', ... } } }), utilisée en secours. */
export function normInterfaces(info, traffic) {
  const tr = Object.values(traffic?.interfaces ?? {});
  return arr(info?.rows).map((r) => {
    const st = r.statistics ?? {};
    const t = tr.find((x) => x?.device === r.device) ?? {};
    return {
      id: r.identifier ?? r.device, descr: r.description ?? r.identifier ?? r.device, device: r.device,
      status: /up|active|associated/i.test(String(r.status ?? '')) ? 'up' : 'down',
      ipv4: ips(r.ipv4), ipv6: ips(r.ipv6), mac: r.macaddr ?? null,
      rxBytes: pick(st, ...RX_B) ?? pick(t, ...RX_B), txBytes: pick(st, ...TX_B) ?? pick(t, ...TX_B),
      rxPkts: pick(st, ...RX_P) ?? pick(t, ...RX_P), txPkts: pick(st, ...TX_P) ?? pick(t, ...TX_P),
      errIn: pick(st, 'inputerrors', 'inerrors', 'ierrors') ?? 0, errOut: pick(st, 'outputerrors', 'outerrors', 'oerrors') ?? 0, drops: pick(st, 'drops', 'dropped') ?? 0,
    };
  });
}

/** Débits par delta de compteurs. `prev` = { ts, byId:{id:{rxBytes,txBytes,rxPkts,txPkts}} }. Reset-safe. */
export function withRates(ifaces, prev, now) {
  const dt = prev ? (now - prev.ts) / 1000 : 0;
  const rate = (cur, old) => (dt > 0 && cur !== null && old !== undefined && old !== null && cur >= old ? Math.round(((cur - old) / dt) * 100) / 100 : null);
  return ifaces.map((i) => {
    const p = prev?.byId?.[i.id];
    return { ...i, rxBps: rate(i.rxBytes, p?.rxBytes) !== null ? Math.round(rate(i.rxBytes, p.rxBytes) * 8) : null, txBps: rate(i.txBytes, p?.txBytes) !== null ? Math.round(rate(i.txBytes, p.txBytes) * 8) : null, rxPps: rate(i.rxPkts, p?.rxPkts), txPps: rate(i.txPkts, p?.txPkts) };
  });
}

export function counterSnapshot(ifaces, now) {
  return { ts: now, byId: Object.fromEntries(ifaces.map((i) => [i.id, { rxBytes: i.rxBytes, txBytes: i.txBytes, rxPkts: i.rxPkts, txPkts: i.txPkts }])) };
}

export function normGateways(res) {
  return arr(res?.items).map((g) => {
    const raw = String(g.status ?? 'none').toLowerCase();
    const health = raw.includes('down') ? 'down' : raw.includes('loss') ? 'loss' : raw.includes('delay') ? 'latency' : raw === 'pending' ? 'pending' : 'ok';
    return { name: g.name, address: g.address ?? null, health, status: g.status_translated ?? g.status ?? null, rttMs: num(g.delay), stddevMs: num(g.stddev), lossPct: num(g.loss) };
  });
}

export function normServices(res) {
  return arr(res?.rows).map((s) => ({ id: String(s.id ?? s.name), name: String(s.name ?? s.id), description: s.description ?? '', running: Number(s.running) === 1 || s.running === true, locked: Number(s.locked) === 1 }));
}

export function normRule(r) {
  return {
    uuid: r.uuid, enabled: String(r.enabled) === '1', action: r.action ?? null, interface: r.interface ?? r['%interface'] ?? null,
    direction: r.direction ?? null, protocol: r.protocol ?? 'any', ipprotocol: r.ipprotocol ?? 'inet',
    sourceNet: r.source_net ?? 'any', sourcePort: r.source_port ?? '', destinationNet: r.destination_net ?? 'any', destinationPort: r.destination_port ?? '',
    source: [r.source_net, r.source_port].filter(Boolean).join(':') || 'any', destination: [r.destination_net, r.destination_port].filter(Boolean).join(':') || 'any',
    description: r.description ?? '',
  };
}
export const normRules = (res) => ({ total: num(res?.total) ?? arr(res?.rows).length, rows: arr(res?.rows).filter((r) => r.uuid).map(normRule) });

export function normAliases(res) {
  return arr(res?.rows).map((a) => ({ uuid: a.uuid, enabled: String(a.enabled) === '1', name: a.name, type: a.type, description: a.description ?? '', content: typeof a.content === 'string' ? a.content.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) : arr(a.content), }));
}

export function normLeases(res) {
  return arr(res?.rows).map((l) => ({ address: l.address ?? l.ip ?? null, mac: l.hwaddr ?? l.mac ?? null, hostname: l.hostname ?? '', expires: l.expire ?? l.ends ?? l.end ?? null, state: l.state ?? l.status ?? null, interface: l.if_descr ?? l.if ?? l.iface ?? null })).filter((l) => l.address);
}

export function normArp(res) {
  return arr(res).map((a) => ({ ip: a.ip, mac: a.mac, interface: a.intf_description ?? a.intf ?? null, hostname: a.hostname ?? '', manufacturer: a.manufacturer ?? '' }));
}

export function normLogs(res) {
  return arr(res?.rows).slice(0, 100).map((l) => ({ ts: l.timestamp ?? null, severity: l.severity ?? null, process: l.process_name ?? null, line: String(l.line ?? '').slice(0, 500) }));
}

/** WAN = interface « wan » sinon première interface up portant une IPv4 qui n'est pas « lan ». */
export function pickWan(ifaces) {
  return ifaces.find((i) => i.id === 'wan') ?? ifaces.find((i) => i.status === 'up' && i.ipv4.length && i.id !== 'lan') ?? null;
}
