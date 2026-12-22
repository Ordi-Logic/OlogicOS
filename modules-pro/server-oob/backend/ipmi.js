// Lectures et commandes IPMI : toutes les commandes sont construites ici (jamais depuis une chaîne utilisateur).
// Le mot de passe voyage via IPMI_PASSWORD (-E) dans le connecteur cœur `ipmi`.
import { OobError } from './validate.js';

const num = (s) => { const n = Number(s); return Number.isFinite(n) ? n : null; };

export function createIpmi(cfg, ctx, { timeoutMs = 15_000, signal } = {}) {
  const target = { host: cfg.host, username: cfg.username, password: cfg.password };
  async function run(argv, { allowRaw = false, okCodes = [0] } = {}) {
    if (signal?.aborted) throw new OobError('TIMEOUT');
    let r;
    try { r = await ctx.connectors.ipmi.exec(target, argv, { timeoutMs, allowRaw }); } catch (e) { throw new OobError(e.code ?? 'CONNECT'); }
    if (!okCodes.includes(r.code)) throw new OobError('IPMI_ERROR');
    return r.stdout;
  }
  return {
    run,
    sdr: async () => parseSdr(await run(['sdr', 'elist'])),
    powerStatus: async () => (/is on/i.test(await run(['chassis', 'power', 'status'])) ? 'On' : 'Off'),
    async identity() {
      const [mc, fru] = await Promise.all([run(['mc', 'info']).catch(() => ''), run(['fru', 'print', '0']).catch(() => '')]);
      return parseIdentity(mc, fru);
    },
    sel: async (limit = 30) => parseSel(await run(['sel', 'elist', 'last', String(limit)])),
    clearSel: () => run(['sel', 'clear']),
    power: (action) => run(['chassis', 'power', action]),
    identify: (on) => run(['chassis', 'identify', on ? 'force' : '0']),
    raw: (argv) => run(argv, { allowRaw: true }),
  };
}

const POWER_MAP = { On: 'on', ForceOff: 'off', GracefulShutdown: 'soft', ForceRestart: 'reset', PowerCycle: 'cycle' };
export const ipmiPowerArg = (action) => POWER_MAP[action];

/** `Inlet Temp | 04h | ok | 7.1 | 22 degrees C` → capteurs typés. */
export function parseSdr(text) {
  const temps = []; const fans = []; const psus = []; const volts = [];
  let watts = null;
  for (const line of String(text).split('\n')) {
    const cols = line.split('|').map((c) => c.trim());
    if (cols.length < 5) continue;
    const [name, , status, , reading] = cols;
    const m = /^(-?\d+(?:\.\d+)?)\s*(degrees C|RPM|Watts|Volts|percent|%)/i.exec(reading);
    const ok = status === 'ok' ? 'OK' : status === 'ns' || status === 'na' ? null : status === 'nc' ? 'Warning' : 'Critical';
    if (/^(PS|PSU|Power Supply)\s*\d*\s*(Status|Fault)?$/i.test(name) && !m) { psus.push({ name, state: ok === 'OK' ? 'Enabled' : status, health: ok, inputVolts: null, outputWatts: null, capacityW: null }); continue; }
    if (!m) continue;
    const value = num(m[1]); const unit = m[2].toLowerCase();
    if (unit === 'degrees c') temps.push({ name: name.replace(/\s*Temp(erature)?$/i, '').trim() || name, kind: /inlet|ambient/i.test(name) ? 'inlet' : /exhaust|outlet/i.test(name) ? 'exhaust' : /cpu|proc/i.test(name) ? 'cpu' : 'other', celsius: value, critical: null, health: ok });
    else if (unit === 'rpm') fans.push({ name: name.replace(/\s*RPM$/i, '').trim(), rpm: value, pct: null, health: ok, state: status === 'ok' ? 'Enabled' : status });
    else if (unit === 'watts' && /pwr consumption|power consumption|sys power|total power|input power/i.test(name)) watts = value;
    else if (unit === 'volts' && /voltage|ps\d|psu/i.test(name)) volts.push({ name, volts: value });
    else if ((unit === 'percent' || unit === '%') && /fan/i.test(name)) fans.push({ name, rpm: null, pct: value, health: ok, state: status === 'ok' ? 'Enabled' : status });
  }
  return { temps, fans, psus, watts, volts };
}

export function parseIdentity(mc, fru) {
  const pick = (text, re) => re.exec(text)?.[1]?.trim() || null;
  return {
    model: pick(fru, /^\s*Product Name\s*:\s*(.+)$/im) ?? pick(fru, /^\s*Board Product\s*:\s*(.+)$/im),
    serviceTag: pick(fru, /^\s*Product Serial\s*:\s*(.+)$/im),
    serial: pick(fru, /^\s*Board Serial\s*:\s*(.+)$/im) ?? pick(fru, /^\s*Product Serial\s*:\s*(.+)$/im),
    bmcFirmware: pick(mc, /^\s*Firmware Revision\s*:\s*(.+)$/im),
  };
}

/** Sévérité d'une entrée SEL : critique > avertissement > info (les retours à la normale « Deasserted » restent info). */
export function selSeverity(text) {
  if (/deasserted/i.test(text)) return 'info';
  if (/uncorrectable|non-recoverable|(upper|lower) critical|\bfail|\bfault|power lost|predictive/i.test(text)) return 'critical';
  if (/non-critical|warning|degraded|correctable|going (high|low)/i.test(text)) return 'warning';
  return 'info';
}

/** `1 | 03/12/2024 | 10:12:45 | Temperature #0x01 | Upper Critical going high | Asserted` */
export function parseSel(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const c = line.split('|').map((x) => x.trim());
    if (c.length < 5 || !/^[0-9a-f]+$/i.test(c[0])) continue;
    const [id, date, time, sensor, desc, dir] = c;
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date);
    const message = [sensor, desc, dir].filter(Boolean).join(' — ');
    out.push({ id, created: m ? `${m[3]}-${m[1]}-${m[2]}T${/^\d\d:\d\d:\d\d$/.test(time) ? time : '00:00:00'}` : null, severity: selSeverity(`${desc} ${dir ?? ''}`), message: message.slice(0, 300), sensor: sensor.replace(/\s*#0x[0-9a-f]+$/i, '') });
  }
  return out.sort((a, b) => String(b.created).localeCompare(String(a.created)));
}
