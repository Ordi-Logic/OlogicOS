// Parseurs de sorties CLI AireOS (Mobility Express). Fonctions pures et tolérantes : une ligne illisible est
// ignorée, jamais une exception. Les colonnes des tableaux sont repérées d'après la ligne de tirets.
import { normMac } from './validate.js';

export const clean = (s) => String(s ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replaceAll('\r\n', '\n').replaceAll('\r', '');
const int = (v) => { const m = /-?\d+/.exec(String(v ?? '')); return m ? Number(m[0]) : null; };

/** Lignes `Clé........ valeur` ou `Clé: valeur` → [[clé, valeur], …] (ordre et doublons conservés). */
export function pairs(text) {
  const out = [];
  for (const raw of clean(text).split('\n')) {
    const m = /^\s*(.*?[^\s.:])\s*(?:\.{2,}|:)\s*(.*?)\s*$/.exec(raw);
    if (m && m[1]) out.push([m[1], m[2]]);
  }
  return out;
}
const find = (ps, re) => ps.find(([k]) => re.test(k))?.[1];
const enabledKey = (ps, re) => ps.some(([k, v]) => re.test(k) && /^enabled/i.test(v));

/** Durée « 12 days 3 hrs 22 mins 5 secs » / « 12 days, 03 h 22 m 10 s » / « 3520 secs » → secondes (null si illisible). */
export function parseUptime(text) {
  const s = String(text ?? '');
  const g = (re) => { const m = re.exec(s); return m ? Number(m[1]) : 0; };
  const d = g(/(\d+)\s*d(?:ays?)?\b/i); const h = g(/(\d+)\s*(?:hrs?|hours?|h)\b/i);
  const m = g(/(\d+)\s*(?:mins?|minutes?|m)\b/i); const sec = g(/(\d+)\s*(?:secs?|seconds?|s)\b/i);
  return /\d/.test(s) && /[a-z]/i.test(s) ? d * 86400 + h * 3600 + m * 60 + sec : null;
}

/** Tableau délimité par une ligne de tirets : [{ 'En-tête': valeur }, …]. S'arrête à la première ligne vide. */
export function parseTable(text) {
  const ls = clean(text).split('\n');
  const di = ls.findIndex((l, i) => i > 0 && /^\s*-{2,}(\s+-{2,})*\s*$/.test(l) && ls[i - 1].trim());
  if (di < 0) return [];
  const starts = [...ls[di].matchAll(/-+/g)].map((m) => m.index);
  const cut = (l, i) => l.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : undefined).trim();
  const heads = starts.map((_, i) => cut(ls[di - 1], i));
  const rows = [];
  for (const l of ls.slice(di + 1)) {
    if (!l.trim()) { if (rows.length) break; else continue; }
    rows.push(Object.fromEntries(heads.map((h, i) => [h, cut(l, i)])));
  }
  return rows;
}
const col = (row, re) => { const k = Object.keys(row).find((x) => re.test(x)); return k === undefined ? undefined : row[k]; };

const radioType = (v) => {
  const s = String(v ?? '').toLowerCase();
  if (!s) return null;
  if (/ax/.test(s)) return '802.11ax';
  if (/ac/.test(s)) return '802.11ac';
  if (/n/.test(s)) return '802.11n';
  if (/g/.test(s)) return '802.11g';
  if (/b/.test(s)) return '802.11b';
  if (/a/.test(s)) return '802.11a';
  return String(v).trim().slice(0, 20);
};

/** Bande depuis le canal (≤ 14 → 2,4 GHz), à défaut depuis le slot de la radio ; null si indéterminable. */
export function bandOf(channel, slot, radios) {
  if (Number.isInteger(channel) && channel > 0) return channel <= 14 ? '2.4' : '5';
  const r = (radios ?? []).find((x) => x.slot === slot);
  if (r?.band) return r.band;
  return slot === 0 ? '2.4' : slot === 1 ? '5' : null;
}

export function parseSysinfo(text) {
  const ps = pairs(text);
  const master = find(ps, /(master|primary).*(ap|controller)|active.*(ap|controller)|mobility express.*(ap|controller)/i);
  return {
    name: find(ps, /^System Name$/i) || null,
    aireosVersion: find(ps, /^Product Version$/i) || null,
    ip: find(ps, /^IP Address$/i) || null,
    uptimeSec: parseUptime(find(ps, /^System Up Time$/i)),
    clients: int(find(ps, /^Number of Active Clients$/i)),
    wlans: int(find(ps, /^Number of WLANs$/i)),
    country: find(ps, /^Configured Country$/i) || null,
    masterAp: master && !/^(none|n\/a|-)$/i.test(master) ? master : null,
  };
}

export function parseApSummary(text) {
  const ps = pairs(text);
  const rows = parseTable(text).map((r) => {
    const name = col(r, /^AP Name$/i);
    const status = col(r, /^(status|state)$/i);
    return {
      name, slots: int(col(r, /^Slots?$/i)), model: col(r, /AP Model/i) || null, mac: normMac(col(r, /MAC/i)),
      ip: col(r, /^IP Address$/i) || null, clients: int(col(r, /^Clients?$/i)) ?? 0,
      status: /disjoin/i.test(status ?? '') ? 'Disjoined' : /download/i.test(status ?? '') ? 'Downloading' : 'Registered',
    };
  }).filter((r) => r.name);
  return { count: int(find(ps, /^Number of APs$/i)), aps: rows };
}

export function parseApConfigGeneral(text) {
  const ps = pairs(text);
  const hint = ps.find(([k]) => /mobility express|primary mobility|\bmaster\b/i.test(k));
  const flag = hint ? (/^(yes|true|enabled|primary|master|active)/i.test(hint[1]) ? true : /^(no|false|disabled|subordinate|secondary|standby)/i.test(hint[1]) ? false : null) : null;
  return {
    name: find(ps, /^Cisco AP Name$/i) || null, mac: normMac(find(ps, /^MAC Address$/i)), ip: find(ps, /^IP Address$/i) || null,
    model: find(ps, /^AP Model$/i) || null, mode: find(ps, /^AP Mode$/i) || null,
    uptimeSec: parseUptime(find(ps, /^AP Up ?Time$/i)) ?? parseUptime(find(ps, /^AP LWAPP Up Time$/i)),
    masterHint: flag,
  };
}

export function parseClientSummary(text) {
  const ps = pairs(text);
  const clients = parseTable(text).map((r) => ({
    mac: normMac(col(r, /^MAC/i)), ap: col(r, /^AP Name$/i) || null, slot: int(col(r, /^Slot$/i)), status: col(r, /^Status$/i) || null,
    wlanId: int(col(r, /^WLAN/i)), protocol: radioType(col(r, /^Protocol$/i)), ip: col(r, /ipv4|^IP Address/i) || null,
  })).filter((c) => c.mac);
  return { count: int(find(ps, /^Number of Clients$/i)), clients };
}

export function parseClientDetail(text) {
  const ps = pairs(text);
  const state = find(ps, /^Policy Manager State$/i) || find(ps, /^Client State$/i) || null;
  const ip = find(ps, /^(Client )?IP Address$/i);
  return {
    mac: normMac(find(ps, /^Client MAC Address$/i)),
    ip: ip && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip : null,
    hostname: find(ps, /host ?name/i) || null,
    username: find(ps, /^Client Username$/i) || null,
    ap: find(ps, /^AP Name$/i) || null, slot: int(find(ps, /^AP radio slot Id$/i)),
    wlanId: int(find(ps, /^Wireless LAN Id$/i)),
    ssid: find(ps, /^Wireless LAN Network Name \(SSID\)$|^SSID$/i) || null,
    protocol: radioType(find(ps, /^Radio Type$/i)),
    channel: int(find(ps, /^Channel$/i)),
    rssi: int(find(ps, /Radio Signal Strength Indicator/i)),
    snr: int(find(ps, /Signal to Noise Ratio/i)),
    state: state ? state.toUpperCase().replace(/\s+/g, '_') : null,
    durationSec: parseUptime(find(ps, /^Connected For$/i)),
  };
}

export function parseWlanSummary(text) {
  return parseTable(text).map((r) => {
    const raw = col(r, /^WLAN Profile Name/i) ?? '';
    const [profile, ...rest] = raw.split(' / ');
    return { id: int(col(r, /^WLAN ID$/i)), profile: profile.trim(), ssid: (rest.join(' / ') || profile).trim(), enabled: /^enabled$/i.test(col(r, /^Status$/i) ?? ''), iface: col(r, /^Interface/i) || null };
  }).filter((w) => w.id !== null);
}

/** `show wlan <id>` : interface, VLAN éventuel et libellé de sécurité (WPA2-PSK, WPA3-SAE, WPA2-802.1X, Open…). */
export function parseWlanDetail(text) {
  const ps = pairs(text);
  const wpa3 = enabledKey(ps, /^WPA3/i); const wpa2 = enabledKey(ps, /^WPA2/i); const wpa1 = enabledKey(ps, /^WPA \(SSN/i);
  const wep = enabledKey(ps, /^Static WEP/i); const dot1x = enabledKey(ps, /^802\.1x$/i) && (wpa1 || wpa2 || wpa3);
  const psk = enabledKey(ps, /^PSK$/i); const sae = enabledKey(ps, /^SAE$/i);
  const base = wpa3 && wpa2 ? 'WPA2/WPA3' : wpa3 ? 'WPA3' : wpa2 ? 'WPA2' : wpa1 ? 'WPA' : wep ? 'WEP' : 'Open';
  const suffix = base === 'Open' || base === 'WEP' ? '' : dot1x ? '-802.1X' : psk ? '-PSK' : sae ? '-SAE' : '';
  const iface = find(ps, /^Interface$/i) || null;
  const v = iface ? (/vlan\s*0*(\d{1,4})/i.exec(iface)?.[1] ?? (/^\d{1,4}$/.test(iface) ? iface : null)) : null;
  return { iface, vlan: v ? Number(v) : null, security: `${base}${suffix}` };
}

/** `show advanced 802.11{a|b} summary` : une ligne par radio (nom d'AP, canal, puissance Tx). */
export function parseAdvancedSummary(text) {
  return parseTable(text).map((r) => {
    const ch = String(col(r, /^Channel/i) ?? ''); const tx = String(col(r, /tx\s?power|^power/i) ?? '');
    return {
      ap: col(r, /^AP Name$/i), channel: int(ch.replace(/[*()]/g, '')), channelAuto: ch.trim().startsWith('*'),
      txLevel: int(tx.replace('*', '').split('/')[0]), txDbm: int(/(-?\d+)\s*dBm/i.exec(tx)?.[1]), txAuto: tx.trim().startsWith('*'),
    };
  }).filter((r) => r.ap);
}

export function parseCpu(text) {
  const m = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(clean(text));
  return m ? Math.min(100, Math.round(Number(m[1]))) : null;
}
export function parseMemory(text) {
  const t = clean(text);
  const total = Number(/total[^\d\n]*(\d+)/i.exec(t)?.[1]); const free = Number(/(?:free|available)[^\d\n]*(\d+)/i.exec(t)?.[1]);
  return total > 0 && free >= 0 && free <= total ? Math.round(((total - free) / total) * 100) : null;
}
