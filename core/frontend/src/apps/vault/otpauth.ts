// Analyse d'un lien `otpauth://totp/…` (celui que contiennent les QR codes d'activation).
export type OtpauthError = 'invalid' | 'hotp' | 'migration';
export type OtpauthFields = Partial<Record<'totpSecret' | 'totpAlgorithm' | 'totpDigits' | 'totpPeriod' | 'account' | 'issuer', string>>;
export type OtpauthResult = { ok: true; fields: OtpauthFields & { totpSecret: string } } | { ok: false; error: OtpauthError };

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

export function parseOtpauth(uri: string): OtpauthResult {
  const text = uri.trim();
  if (/^otpauth-migration:/i.test(text)) return { ok: false, error: 'migration' };
  const m = /^otpauth:\/\/([a-z]+)\/([^?#]*)\?([^#]*)/i.exec(text);
  if (!m) return { ok: false, error: 'invalid' };
  if (m[1]!.toLowerCase() === 'hotp') return { ok: false, error: 'hotp' };
  if (m[1]!.toLowerCase() !== 'totp') return { ok: false, error: 'invalid' };
  const q = new URLSearchParams(m[3]);
  const totpSecret = (q.get('secret') ?? '').replace(/[\s-]+/g, '').replace(/=+$/, '').toUpperCase();
  const totpAlgorithm = (q.get('algorithm') ?? 'SHA1').toUpperCase();
  const totpDigits = q.get('digits') ?? '6';
  const totpPeriod = q.get('period') ?? '30';
  if (!/^[A-Z2-7]{16,256}$/.test(totpSecret) || !['SHA1', 'SHA256', 'SHA512'].includes(totpAlgorithm)
    || !['6', '7', '8'].includes(totpDigits) || !/^([5-9]|[1-9][0-9]|[12][0-9]{2}|300)$/.test(totpPeriod)) return { ok: false, error: 'invalid' };
  // Libellé « Émetteur:compte » ; le paramètre `issuer` l'emporte.
  const label = decode(m[2]!);
  const colon = label.indexOf(':');
  const account = (colon < 0 ? label : label.slice(colon + 1)).trim().slice(0, 256);
  const issuer = (q.get('issuer') ?? (colon < 0 ? '' : label.slice(0, colon))).trim().slice(0, 128);
  return { ok: true, fields: { totpSecret, totpAlgorithm, totpDigits, totpPeriod, ...(account ? { account } : {}), ...(issuer ? { issuer } : {}) } };
}
