// Décodage pur des valeurs SNMP Printer-MIB (RFC 3805) et Host-Resources-MIB (RFC 2790) + normalisation IPP.
// Aucune E/S : testable sans équipement.

/** hrPrinterDetectedErrorState : bits (octet 1 = MSB d'abord, RFC 2790). */
const ERROR_BITS = ['lowPaper', 'noPaper', 'lowToner', 'noToner', 'doorOpen', 'jammed', 'offline', 'serviceRequested',
  'inputTrayMissing', 'outputTrayMissing', 'markerSupplyMissing', 'outputNearFull', 'outputFull', 'inputTrayEmpty', 'overduePreventMaint'];

/** Valeur SNMP (chaîne imprimable, `0x…` hexadécimal ou Buffer) → octets. */
export function toBytes(v) {
  if (Buffer.isBuffer(v)) return v;
  if (typeof v !== 'string') return Buffer.alloc(0);
  if (/^0x([0-9a-f]{2})*$/i.test(v)) return Buffer.from(v.slice(2), 'hex');
  return Buffer.from(v, 'latin1');
}

/** → ['jammed', 'lowToner', …] (liste vide si aucun bit levé ou valeur absente). */
export function decodeErrorState(v) {
  const b = toBytes(v); const out = [];
  for (let i = 0; i < ERROR_BITS.length; i++) {
    const byte = b[Math.floor(i / 8)];
    if (byte !== undefined && (byte & (0x80 >> (i % 8)))) out.push(ERROR_BITS[i]);
  }
  return out;
}

export const PRINTER_STATUS = { 1: 'other', 2: 'unknown', 3: 'idle', 4: 'printing', 5: 'warmup' };

/** prtMarkerSuppliesType → famille. */
export function supplyKind(type, description = '') {
  const t = Number(type);
  if ([3, 21, 10].includes(t)) return 'toner';
  if ([5, 6, 7].includes(t)) return 'ink';
  if (t === 9) return 'drum';
  if ([4, 8, 14].includes(t)) return 'waste';
  if ([15, 11, 17, 22].includes(t)) return 'fuser';
  if (t === 20) return 'transfer';
  if (t === 18 || t === 19) return 'cleaner';
  const d = String(description).toLowerCase();
  if (/toner|cartridge|cartouche/.test(d)) return 'toner';
  if (/ink|encre/.test(d)) return 'ink';
  if (/drum|tambour|opc|imaging/.test(d)) return 'drum';
  if (/waste|r[ée]cup/.test(d)) return 'waste';
  if (/fuser|fusion/.test(d)) return 'fuser';
  return 'other';
}

const COLOR_WORDS = [['black', /black|noir|\bbk\b|\bk\b|schwarz|negro/], ['cyan', /cyan/], ['magenta', /magenta/], ['yellow', /yellow|jaune|\by\b|gelb|amarillo/]];
/** Couleur depuis prtMarkerColorantValue (prioritaire) puis description. → black|cyan|magenta|yellow|other */
export function supplyColor(colorant, description = '') {
  for (const src of [colorant, description]) {
    const s = String(src ?? '').toLowerCase();
    if (!s) continue;
    for (const [name, re] of COLOR_WORDS) if (re.test(s)) return name;
  }
  return 'other';
}

/**
 * Niveau d'un consommable (RFC 3805 §« prtMarkerSuppliesLevel ») :
 * -1 = autre, -2 = inconnu, -3 = « il en reste au moins un » (OK sans pourcentage), ≥ 0 = unités de `max`.
 * → { pct: 0–100 | null, state: 'ok' | 'known' | 'unknown' }
 */
export function supplyLevel(level, max) {
  const l = Number(level); const m = Number(max);
  if (!Number.isFinite(l) || l === -2 || l === -1) return { pct: null, state: 'unknown' };
  if (l === -3) return { pct: null, state: 'ok' };
  if (!Number.isFinite(m) || m <= 0) return { pct: null, state: 'unknown' };
  return { pct: Math.max(0, Math.min(100, Math.round((l / m) * 100))), state: 'known' };
}

/** IPP `printer-state-reasons` → codes d'erreur normalisés (mêmes noms que decodeErrorState). */
export function reasonsToErrors(reasons) {
  const out = new Set();
  for (const raw of [].concat(reasons ?? [])) {
    const r = String(raw).replace(/-(report|warning|error)$/, '');
    if (r === 'toner-low' || r === 'marker-supply-low') out.add('lowToner');
    else if (r === 'toner-empty' || r === 'marker-supply-empty') out.add('noToner');
    else if (r === 'media-low') out.add('lowPaper');
    else if (r === 'media-empty' || r === 'media-needed') out.add('noPaper');
    else if (r === 'media-jam') out.add('jammed');
    else if (r === 'cover-open' || r === 'door-open' || r === 'interlock-open') out.add('doorOpen');
    else if (r === 'offline' || r === 'shutdown' || r === 'paused' || r === 'moving-to-paused') out.add('offline');
    else if (r === 'service-requested' || r === 'fuser-over-temp' || r === 'fuser-under-temp' || r === 'other' ) { if (r !== 'other') out.add('serviceRequested'); }
    else if (r === 'input-tray-missing') out.add('inputTrayMissing');
    else if (r === 'output-tray-missing') out.add('outputTrayMissing');
    else if (r === 'output-area-full') out.add('outputFull');
    else if (r === 'output-area-almost-full') out.add('outputNearFull');
    else if (r === 'maintenance-needed') out.add('overduePreventMaint');
  }
  return [...out];
}

/** Libellé court de la pastille d'état (clé i18n côté UI). */
export function deriveState({ status, printerState, errors = [], supplies = [], lowThreshold = 15 }) {
  if (status === 'down') return 'offline';
  if (errors.includes('jammed') || errors.includes('doorOpen') || errors.includes('serviceRequested') || errors.includes('offline') || errors.includes('overduePreventMaint')) return 'error';
  if (errors.includes('noPaper') || errors.includes('noToner')) return 'error';
  const tonerLow = errors.includes('lowToner') || supplies.some((s) => (s.kind === 'toner' || s.kind === 'ink') && s.pct !== null && s.pct <= lowThreshold);
  if (tonerLow) return 'toner';
  if (printerState === 'printing') return 'printing';
  return 'ready';
}
