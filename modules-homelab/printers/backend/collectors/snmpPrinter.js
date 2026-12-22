// Collecteur SNMP : Printer-MIB (RFC 3805, 1.3.6.1.2.1.43) + Host-Resources-MIB (RFC 2790, 1.3.6.1.2.1.25.3).
// Retourne un instantané normalisé ; une imprimante muette lève PrinterError('NO_SNMP') (le mode auto bascule alors sur IPP).
import { snmpTarget, PrinterError } from '../common.js';
import { decodeErrorState, PRINTER_STATUS, supplyKind, supplyColor, supplyLevel } from '../decode.js';

export const O = Object.freeze({
  sysDescr: '1.3.6.1.2.1.1.1.0',
  hrDeviceDescr: '1.3.6.1.2.1.25.3.2.1.3',
  hrPrinterStatus: '1.3.6.1.2.1.25.3.5.1.1',
  hrPrinterErrorState: '1.3.6.1.2.1.25.3.5.1.2',
  serial: '1.3.6.1.2.1.43.5.1.1.17.1',
  lifeCount: '1.3.6.1.2.1.43.10.2.1.4.1.1',
  console: '1.3.6.1.2.1.43.16.5.1.2',
  supplies: '1.3.6.1.2.1.43.11.1.1',
  colorant: '1.3.6.1.2.1.43.12.1.1',
  inputs: '1.3.6.1.2.1.43.8.2.1',
});
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const clean = (s, max = 120) => String(s ?? '').replace(/[^\x20-\x7e -￿]/g, ' ').trim().slice(0, max);

/** Regroupe un walk de table par colonne : { [col]: { [rowKey]: valeur } } (rowKey = suffixe d'index après la colonne). */
function byColumn(rows, base) {
  const out = {};
  const prefix = base.length + 1;
  for (const r of rows) {
    if (!r.oid.startsWith(`${base}.`) || r.error) continue;
    const [col, ...idx] = r.oid.slice(prefix).split('.');
    (out[col] ??= {})[idx.join('.')] = r.value;
  }
  return out;
}

/** Version pure (testable) : convertit les résultats bruts en instantané. */
export function buildSnapshot({ sys, status, errorState, deviceDescr, serial, life, lcd, supplyRows, colorantRows, inputRows }) {
  const colorants = {};
  for (const [k, v] of Object.entries(byColumn(colorantRows, O.colorant)['4'] ?? {})) colorants[k.split('.').pop()] = v;
  const sup = byColumn(supplyRows, O.supplies);
  const supplies = Object.keys(sup['6'] ?? sup['9'] ?? {}).map((key) => {
    const description = clean(sup['6']?.[key]);
    const type = num(sup['5']?.[key]);
    const kind = supplyKind(type, description);
    const max = num(sup['8']?.[key]); const levelRaw = num(sup['9']?.[key]);
    const { pct, state } = supplyLevel(levelRaw, max);
    const receptacle = num(sup['4']?.[key]) === 4; // classe « remplissage » (bac récupérateur) : le niveau mesure le plein, pas le reste
    return { index: key, kind, receptacle, color: supplyColor(colorants[String(sup['3']?.[key])], description), description, pct, state, level: levelRaw, max };
  }).sort((a, b) => a.index.localeCompare(b.index, undefined, { numeric: true }));
  const inp = byColumn(inputRows, O.inputs);
  const trays = Object.keys(inp['13'] ?? inp['10'] ?? inp['9'] ?? {}).map((key) => {
    const max = num(inp['9']?.[key]); const level = num(inp['10']?.[key]);
    return {
      index: key, name: clean(inp['13']?.[key]) || `#${key}`, media: clean(inp['12']?.[key]), max, level,
      pct: level !== null && max > 0 && level >= 0 ? Math.min(100, Math.round((level / max) * 100)) : null,
      empty: level === 0, // -3 = au moins une feuille, -2 inconnu, -1 autre
    };
  });
  return {
    protocol: 'snmp', model: clean(deviceDescr) || clean(sys), sysDescr: clean(sys, 200), serial: clean(serial, 64) || null,
    printerState: PRINTER_STATUS[num(status)] ?? 'unknown', errors: decodeErrorState(errorState),
    lcd: lcd.map((l) => clean(l, 80)).filter(Boolean).slice(0, 8), supplies, trays, pageCount: num(life) >= 0 ? num(life) : null,
  };
}

const ok = (r) => (r && !r.error ? r.value : undefined);

export async function collectSnmp(ctx, cfg) {
  const snmp = ctx.connectors.snmp; const t = snmpTarget(cfg);
  let scalars;
  try { scalars = await snmp.get(t, [O.sysDescr, O.serial, O.lifeCount]); } catch (e) { throw new PrinterError(e?.code === 'AUTH' ? 'AUTH' : 'NO_SNMP'); }
  const sys = ok(scalars[0]);
  if (sys === undefined) throw new PrinterError('NO_SNMP');
  const walk = async (oid, max = 400) => { try { return await snmp.walk(t, oid, { maxResults: max }); } catch { return []; } };
  const [st, es, dd, lcd, supplyRows, colorantRows, inputRows] = await Promise.all([
    walk(O.hrPrinterStatus, 8), walk(O.hrPrinterErrorState, 8), walk(O.hrDeviceDescr, 64), walk(O.console, 16),
    walk(O.supplies, 600), walk(O.colorant, 64), walk(O.inputs, 400),
  ]);
  // Plusieurs hrPrinterEntry possibles : on prend la première ; la description du périphérique de même index sinon la première « printer ».
  const first = (rows) => rows.find((r) => !r.error);
  const idx = first(st)?.oid.split('.').pop();
  const descr = dd.find((r) => r.oid.endsWith(`.${idx}`)) ?? dd.find((r) => /print|laser|jet|mfc|workcentre|imageRunner/i.test(String(r.value))) ?? first(dd);
  return buildSnapshot({
    sys, status: first(st)?.value, errorState: first(es)?.value, deviceDescr: descr?.value, serial: ok(scalars[1]), life: ok(scalars[2]),
    lcd: lcd.filter((r) => !r.error).map((r) => r.value), supplyRows, colorantRows, inputRows,
  });
}

/** Sonde d'identification rapide (détection) : sysDescr + prtGeneralSerialNumber. */
export async function probeSnmp(ctx, cfg) {
  const r = await ctx.connectors.snmp.get(snmpTarget(cfg), [O.sysDescr, O.serial]);
  return { sysDescr: ok(r[0]) ?? null, serial: ok(r[1]) ?? null };
}
