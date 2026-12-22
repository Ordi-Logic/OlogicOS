// SMS : validation nord-américaine, segmentation, normalisation des lignes VoIP.ms et envoi (unitaire / groupé).
import { VoipError } from './client.js';

export const MAX_MESSAGE = 1600;
export const MAX_RECIPIENTS = 50;
export const SEND_PAUSE_MS = 500;
const SEG_GSM = 160;
const SEG_UCS2 = 70;

const invalid = () => new VoipError('invalid_input');

/** Numéro nord-américain → 10 chiffres (accepte +1, 1, espaces, tirets, parenthèses, points). */
export function normalizeNanp(input) {
  if (typeof input !== 'string' && typeof input !== 'number') throw invalid();
  const raw = String(input).trim();
  if (!/^\+?[\d\s().-]{10,20}$/.test(raw)) throw invalid();
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) throw invalid();
  return d;
}

// Alphabet GSM 03.38 (de base + extension) : tout autre caractère force l'encodage UCS-2 (70 car./segment).
const GSM = new Set(Array.from('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà^{}\\[~]|€'));
export const isGsm7 = (text) => Array.from(text).every((c) => GSM.has(c));

/** { encoding, length, perSegment, segments } — segments = ceil(longueur / taille d'un segment). */
export function countSegments(text) {
  const chars = Array.from(String(text ?? ''));
  const gsm = chars.every((c) => GSM.has(c));
  const perSegment = gsm ? SEG_GSM : SEG_UCS2;
  return { encoding: gsm ? 'gsm7' : 'ucs2', length: chars.length, perSegment, segments: chars.length ? Math.ceil(chars.length / perSegment) : 0 };
}

/** Découpe un message en morceaux envoyables (sans couper un point de code). */
export function splitMessage(text) {
  const { perSegment } = countSegments(text);
  const chars = Array.from(text);
  const out = [];
  for (let i = 0; i < chars.length; i += perSegment) out.push(chars.slice(i, i + perSegment).join(''));
  return out;
}

export function validateMessage(message) {
  if (typeof message !== 'string' || !message.trim() || Array.from(message).length > MAX_MESSAGE) throw invalid();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(message)) throw invalid();
  return message;
}

export function validateRecipients(list) {
  if (!Array.isArray(list) || !list.length) throw invalid();
  const out = [...new Set(list.map(normalizeNanp))];
  if (out.length > MAX_RECIPIENTS) throw invalid();
  return out;
}

// ── Dates : getSMS renvoie l'heure de New York (le paramètre `timezone` n'est pas utilisé pour rester déterministe) ──
const NY = 'America/New_York';
const partsIn = (ms, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));

/** "YYYY-MM-DD HH:mm:ss" (heure de New York) → Date UTC. null si illisible. */
export function easternToDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s ?? ''));
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  let utc = wall;
  for (let i = 0; i < 2; i++) { // 2 itérations : stable autour des changements d'heure
    const p = partsIn(utc, NY);
    utc = wall - (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utc);
  }
  return new Date(utc);
}

/** Date (ms ou Date) → "YYYY-MM-DD" à New York, pour les paramètres from/to de getSMS. */
export function easternDay(ms) {
  const p = partsIn(+ms, NY);
  return `${p.year}-${p.month}-${p.day}`;
}

const digitsOf = (s) => String(s ?? '').replace(/\D/g, '');
export const preview = (text, n = 160) => String(text ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, n);

/** Ligne getSMS → document normalisé (ou null si inutilisable). */
export function normalizeSms(row) {
  const id = String(row?.id ?? '').trim();
  const date = easternToDate(row?.date);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !date) return null;
  const media = [];
  for (const [k, v] of Object.entries(row)) {
    if (/^col_media\d*$/.test(k) && typeof v === 'string' && /^https?:\/\//i.test(v)) media.push(v.slice(0, 500));
  }
  const message = String(row.message ?? '').slice(0, 4000);
  const contact = digitsOf(row.contact) || String(row.contact ?? '').slice(0, 32);
  return {
    id, date, direction: String(row.type) === '1' ? 'in' : 'out',
    did: digitsOf(row.did).slice(-10), contact: contact.length > 10 ? contact.slice(-10) : contact,
    message, media: media.slice(0, 5), segments: countSegments(message).segments,
  };
}

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));
const FATAL = new Set(['AUTH', 'ip_not_enabled', 'api_disabled', 'TIMEOUT', 'CONNECT']);

/**
 * Envoie `message` à chaque destinataire (pause de 500 ms entre deux appels sendSMS, découpage en segments).
 * Retourne [{ dst, ok, code?, segments }] ; une erreur d'authentification / réseau interrompt le reste du lot.
 */
export async function sendMessages(api, { did, destinations, message }, { sleep = sleepReal, onSent } = {}) {
  const chunks = splitMessage(message);
  const results = [];
  let first = true; let aborted = null;
  for (const dst of destinations) {
    if (aborted) { results.push({ dst, ok: false, code: aborted, segments: 0 }); continue; }
    let sent = 0; let code = null;
    for (const chunk of chunks) {
      if (!first) await sleep(SEND_PAUSE_MS);
      first = false;
      try {
        const r = await api.call('sendSMS', { did, dst, message: chunk });
        sent++;
        if (onSent) await onSent({ dst, message: chunk, id: r.sms ?? r.id ?? null });
      } catch (e) { code = e.code ?? 'error'; break; }
    }
    if (code && FATAL.has(code)) aborted = code;
    results.push({ dst, ok: !code, ...(code ? { code } : {}), segments: sent });
  }
  return results;
}
