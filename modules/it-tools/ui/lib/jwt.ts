import { ToolError } from './cidr';
import { base64Decode } from './codecs';

export interface DecodedJwt {
  header: Record<string, unknown>; payload: Record<string, unknown>;
  claims: { name: 'iat' | 'nbf' | 'exp'; date: Date; state: 'past' | 'valid' | 'expired' | 'notYet' | 'future' }[];
}

function part(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(base64Decode(text));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch { /* ci-dessous */ }
  throw new ToolError('invalidJwt');
}

export function decodeJwt(token: string, now = Date.now()): DecodedJwt {
  const parts = token.trim().replace(/^Bearer\s+/i, '').split('.');
  if (parts.length !== 3) throw new ToolError(parts.length === 5 ? 'encryptedJwt' : 'invalidJwt');
  const header = part(parts[0]);
  const payload = part(parts[1]);
  const claims: DecodedJwt['claims'] = [];
  for (const name of ['iat', 'nbf', 'exp'] as const) {
    const v = payload[name];
    if (typeof v !== 'number') continue;
    const date = new Date(v * 1000);
    if (Number.isNaN(date.getTime())) continue;
    const future = date.getTime() > now;
    const state = name === 'exp' ? (future ? 'valid' : 'expired') : name === 'nbf' ? (future ? 'notYet' : 'valid') : future ? 'future' : 'past';
    claims.push({ name, date, state });
  }
  return { header, payload, claims };
}
