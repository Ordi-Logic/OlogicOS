// Client Redfish : tout passe par ctx.connectors.rest ; la cible est reconstruite à CHAQUE appel depuis la config.
// Les identifiants Systems/Chassis/Managers sont découverts (Dell « System.Embedded.1 », Supermicro « 1 »…).
import { OobError } from './validate.js';

const PREFIX = '/redfish/v1/';
const ODATA = '@odata.id';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);

const safePath = (p) => {
  if (typeof p !== 'string' || !p.startsWith(PREFIX) || p.includes('..') || /[\s\\]/.test(p)) throw new OobError('PROTOCOL');
  return p;
};
const link = (o) => (o && typeof o === 'object' ? o[ODATA] : undefined);

export function createRedfish(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = `https://${cfg.host.includes(':') ? `[${cfg.host}]` : cfg.host}:${cfg.httpsPort ?? 443}/`;
  const ids = {};

  const call = async (method, path, { json, query } = {}) => {
    if (signal?.aborted) throw new OobError('TIMEOUT');
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path: safePath(path), method, query, timeoutMs, maxBytes: 4 * 1024 * 1024,
        ...(json !== undefined ? { json } : {}),
        insecure: cfg.insecure,
        auth: { type: 'basic', username: cfg.username, password: cfg.password },
      });
    } catch (e) { throw new OobError(e.code ?? 'CONNECT'); } // code du connecteur, jamais le message brut
    if (res.status === 401) throw new OobError('AUTH', 401);
    if (res.status === 403) throw new OobError('FORBIDDEN', 403);
    if (res.status === 404) throw new OobError('NOT_FOUND', 404);
    if (res.status === 400 || res.status === 405 || res.status === 422) throw new OobError('invalid_request', res.status);
    if (res.status >= 400) throw new OobError(`http_${res.status}`, res.status);
    return res.body;
  };
  const get = (path, query) => call('GET', path, { query });

  async function first(kind) {
    if (ids[kind]) return ids[kind];
    const col = await get(`${PREFIX}${kind}`);
    const id = link(col?.Members?.[0]);
    if (!id) throw new OobError('PROTOCOL');
    ids[kind] = safePath(id);
    return ids[kind];
  }

  /** Service de journal SEL : { entries, clear } (chemins Redfish). */
  async function selService() {
    if (ids.sel) return ids.sel;
    const roots = [await first('Managers'), await first('Systems')];
    let fallback = null;
    for (const root of roots) {
      let col;
      try { const r = await get(root); col = link(r?.LogServices) && await get(link(r.LogServices)); } catch { col = null; }
      for (const m of col?.Members ?? []) {
        const p = link(m); if (!p) continue;
        let svc; try { svc = await get(p); } catch { continue; }
        const entry = {
          entries: safePath(link(svc.Entries) ?? `${p}/Entries`),
          clear: safePath(svc.Actions?.['#LogService.ClearLog']?.target ?? `${p}/Actions/LogService.ClearLog`),
        };
        if (/sel/i.test(`${svc.Id} ${svc.Name}`)) { ids.sel = entry; return entry; }
        fallback ??= entry;
      }
    }
    if (!fallback) throw new OobError('NOT_FOUND', 404);
    ids.sel = fallback;
    return fallback;
  }

  return {
    system: async () => get(await first('Systems')),
    manager: async () => get(await first('Managers')),
    thermal: async () => get(`${await first('Chassis')}/Thermal`),
    power: async () => get(`${await first('Chassis')}/Power`),
    async storage() {
      const base = await first('Systems');
      const col = await get(`${base}/Storage`);
      const out = [];
      for (const m of (col?.Members ?? []).slice(0, 16)) {
        const ctrl = await get(safePath(link(m)));
        const drives = [];
        for (const d of (ctrl.Drives ?? []).slice(0, 64)) { try { drives.push(await get(safePath(link(d)))); } catch { /* disque absent */ } }
        out.push({ ctrl, drives });
      }
      return out;
    },
    async memory() {
      const col = await get(`${await first('Systems')}/Memory`);
      const out = [];
      for (const m of (col?.Members ?? []).slice(0, 64)) {
        try {
          const dimm = await get(safePath(link(m)));
          let metrics = null;
          const mp = link(dimm.Metrics);
          if (mp) { try { metrics = await get(safePath(mp)); } catch { /* métriques absentes */ } }
          out.push({ dimm, metrics });
        } catch { /* barrette absente */ }
      }
      return out;
    },
    async sel(limit = 30) {
      const svc = await selService();
      const head = await get(svc.entries, { $top: 1 });
      const total = num(head?.['Members@odata.count']) ?? head?.Members?.length ?? 0;
      const body = await get(svc.entries, { $skip: Math.max(0, total - limit), $top: limit });
      return body?.Members ?? [];
    },
    async clearSel() { const svc = await selService(); await call('POST', svc.clear, { json: {} }); },
    async reset(resetType) { await call('POST', `${await first('Systems')}/Actions/ComputerSystem.Reset`, { json: { ResetType: resetType } }); },
    async setLed(on) {
      const path = await first('Systems');
      try { await call('PATCH', path, { json: { LocationIndicatorActive: on } }); } catch (e) {
        if (e.code !== 'invalid_request') throw e;
        await call('PATCH', path, { json: { IndicatorLED: on ? 'Blinking' : 'Off' } }); // BMC plus anciens
      }
    },
  };
}

// ── Normalisation (fonctions pures, testées sans réseau) ─────────────────────────────────────
export const normHealth = (s) => {
  const h = s?.HealthRollup ?? s?.Health;
  return h === 'OK' || h === 'Warning' || h === 'Critical' ? h : null;
};

export function normSystem(sys, mgr) {
  return {
    model: sys?.Model ?? null,
    serviceTag: sys?.SKU ?? null, // Dell : SKU = Service Tag
    serial: sys?.SerialNumber ?? null,
    biosVersion: sys?.BiosVersion ?? null,
    bmcFirmware: mgr?.FirmwareVersion ?? null,
    powerState: sys?.PowerState === 'On' ? 'On' : sys?.PowerState === 'Off' ? 'Off' : sys?.PowerState ?? null,
    health: normHealth(sys?.Status),
    ledOn: typeof sys?.LocationIndicatorActive === 'boolean' ? sys.LocationIndicatorActive : sys?.IndicatorLED ? sys.IndicatorLED !== 'Off' : null,
  };
}

export function tempKind(name = '') {
  if (/inlet|ambient/i.test(name)) return 'inlet';
  if (/exhaust|outlet/i.test(name)) return 'exhaust';
  if (/cpu|proc/i.test(name)) return 'cpu';
  return 'other';
}

export function normThermal(th) {
  const temps = (th?.Temperatures ?? []).filter((t) => num(t.ReadingCelsius) !== null).map((t) => ({
    name: String(t.Name ?? t.MemberID ?? 'temp').replace(/\s*Temp(erature)?$/i, '').trim() || String(t.Name),
    kind: tempKind(t.Name), celsius: round1(t.ReadingCelsius), critical: num(t.UpperThresholdCritical), health: normHealth(t.Status),
  }));
  const fans = (th?.Fans ?? []).map((f) => {
    const reading = num(f.Reading ?? f.ReadingRPM);
    const percent = f.ReadingUnits === 'Percent';
    const max = num(f.MaxReadingRange);
    return {
      name: String(f.FanName ?? f.Name ?? f.MemberID ?? 'fan'),
      rpm: percent ? null : reading,
      pct: percent ? reading : reading !== null && max ? Math.min(100, Math.round((reading / max) * 100)) : null,
      health: normHealth(f.Status), state: f.Status?.State ?? null,
    };
  });
  return { temps, fans };
}

export function normPower(pw) {
  const psus = (pw?.PowerSupplies ?? []).map((p, i) => ({
    name: String(p.Name ?? `PSU${i + 1}`), state: p.Status?.State ?? null, health: normHealth(p.Status),
    inputVolts: num(p.LineInputVoltage), outputWatts: num(p.PowerOutputWatts ?? p.LastPowerOutputWatts), capacityW: num(p.PowerCapacityWatts),
  }));
  return { watts: num(pw?.PowerControl?.[0]?.PowerConsumedWatts), psus };
}

const SEVERITY = { OK: 'info', Warning: 'warning', Critical: 'critical' };
export function normSel(entries, limit = 30) {
  return (entries ?? []).map((e) => ({
    id: String(e.Id ?? e.EntryCode ?? ''),
    created: typeof e.Created === 'string' ? e.Created : null,
    severity: SEVERITY[e.Severity] ?? 'info',
    message: String(e.Message ?? '').slice(0, 300),
    sensor: e.SensorType ?? e.EntryType ?? null,
  })).sort((a, b) => String(b.created).localeCompare(String(a.created))).slice(0, limit);
}

export function normStorage(list) {
  const controllers = []; const drives = [];
  for (const { ctrl, drives: ds } of list ?? []) {
    controllers.push({ name: String(ctrl.Name ?? ctrl.Id ?? 'controller'), model: ctrl.StorageControllers?.[0]?.Model ?? null, health: normHealth(ctrl.Status), state: ctrl.Status?.State ?? null });
    for (const d of ds) drives.push({ name: String(d.Name ?? d.Id), controller: String(ctrl.Name ?? ctrl.Id ?? ''), model: d.Model ?? null, capacityGB: num(d.CapacityBytes) ? Math.round(d.CapacityBytes / 1e9) : null, media: d.MediaType ?? null, health: normHealth(d.Status), state: d.Status?.State ?? null, predictedFailure: d.FailurePredicted === true });
  }
  return { controllers, drives };
}

export function normMemory(list) {
  return (list ?? []).filter((m) => m.dimm?.Status?.State !== 'Absent').map(({ dimm, metrics }) => ({
    name: String(dimm.Name ?? dimm.Id), capacityMiB: num(dimm.CapacityMiB), speedMhz: num(dimm.OperatingSpeedMhz), health: normHealth(dimm.Status), state: dimm.Status?.State ?? null,
    eccCorrectable: num(metrics?.LifeTime?.CorrectableECCErrorCount ?? metrics?.CurrentPeriod?.CorrectableECCErrorCount),
    eccUncorrectable: num(metrics?.LifeTime?.UncorrectableECCErrorCount ?? metrics?.CurrentPeriod?.UncorrectableECCErrorCount),
  }));
}
