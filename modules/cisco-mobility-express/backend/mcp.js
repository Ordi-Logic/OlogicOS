// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés).
// Les erreurs exposées sont des codes : aucun secret dans les messages.
import * as A from './actions.js';
import { audit } from './state.js';
import { normMac } from './validate.js';

const MAX_CLIENTS = 500;
const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const apBrief = (a) => ({ name: a.name, model: a.model, role: a.role, status: a.status, ip: a.ip, mac: a.mac, uptimeSec: a.uptimeSec, clients: a.clients, radios: a.radios.map((r) => ({ slot: r.slot, band: r.band, channel: r.channel, txDbm: r.txDbm, txLevel: r.txLevel })) });
const clientBrief = (c) => ({ mac: c.mac, ip: c.ip, hostname: c.hostname, ap: c.ap, ssid: c.ssid, band: c.band, protocol: c.protocol, rssi: c.rssi, snr: c.snr, state: c.state, durationSec: c.durationSec });

export const getControllerStatus = (_a, ctx) => guard(async () => {
  const s = await A.fresh(ctx.instance, ctx, { signal: ctx.signal });
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s.status, ts: s.ts, controller: s.controller,
    aps: s.aps.map(apBrief), wlans: s.wlans, clientsByBand: s.clientsByBand, alerts: s.alerts, configDirty: s.configDirty,
  };
});

export const listClients = (args, ctx) => guard(async () => {
  const s = await A.fresh(ctx.instance, ctx, { signal: ctx.signal });
  const all = s.clients.filter((c) => (!args.apName || c.ap === args.apName) && (!args.ssid || c.ssid === args.ssid) && (!args.band || c.band === args.band));
  return { instanceId: ctx.instance.id, total: all.length, truncated: all.length > MAX_CLIENTS, clients: all.slice(0, MAX_CLIENTS).map(clientBrief) };
});

export const findClient = (args, ctx) => guard(async () => {
  const s = await A.fresh(ctx.instance, ctx, { signal: ctx.signal });
  const q = String(args.query).trim().toLowerCase(); const hex = q.replace(/[:.-]/g, '');
  const hit = (c) => c.hostname?.toLowerCase().includes(q) || c.ip?.includes(q) || c.username?.toLowerCase().includes(q) || (/^[0-9a-f]{2,12}$/.test(hex) && c.mac.replaceAll(':', '').includes(hex)) || c.mac === normMac(q);
  const found = s.clients.filter(hit);
  return { instanceId: ctx.instance.id, found: found.length, clients: found.slice(0, 50).map(clientBrief) };
});

export const toggleWlan = (args, ctx) => guard(async () => {
  const r = await A.setWlan(ctx.instance, ctx, { wlanId: args.wlanId, enabled: args.enabled }, { signal: ctx.signal });
  await audit(ctx, ctx.instance, 'wlan', `${args.wlanId}:${args.enabled ? 'enable' : 'disable'}`, 'ok', 'mcp');
  return r;
});

export const apAction = (args, ctx) => guard(async () => {
  const r = args.action === 'reboot'
    ? await A.rebootAp(ctx.instance, ctx, { name: args.apName, confirmMaster: args.confirmMaster === true }, { signal: ctx.signal })
    : await A.flashLed(ctx.instance, ctx, { name: args.apName }, { signal: ctx.signal });
  await audit(ctx, ctx.instance, args.action === 'reboot' ? 'reboot' : 'led', args.apName, 'ok', 'mcp');
  return r;
});

/** Faits de topologie (factsVersion 1) : points d'accès (MAC Ethernet) et clients Wi-Fi. Lecture seule. */
export const getTopologyFacts = (_a, ctx) => guard(async () => {
  const s = await A.fresh(ctx.instance, ctx, { signal: ctx.signal });
  return {
    factsVersion: 1, priority: 60, ts: Date.now(),
    devices: s.aps.map((a) => ({ key: `ap:${a.name}`, role: 'wifi-ap', name: a.name, macs: a.mac ? [a.mac] : [], ips: a.ip ? [a.ip] : [], model: a.model ?? null, status: a.status === 'Disjoined' ? 'down' : 'up', meta: { apRole: a.role } })),
    clients: s.clients.slice(0, MAX_CLIENTS * 2).map((c) => ({ mac: c.mac, ip: c.ip, hostname: c.hostname, apName: c.ap, band: c.band, rssi: c.rssi, ssid: c.ssid })),
  };
});
