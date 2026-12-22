import { ToolError } from './cidr';

export const CHARSETS = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits: '0123456789',
  symbols: '!#$%&()*+-.:;<=>?@[]^_{}~',
};
export type Charset = keyof typeof CHARSETS;
const AMBIGUOUS = /[Il1O0o]/g;

/** Entier uniforme dans [0, max) par rejet. `getRandomValues` est disponible même en HTTP simple (contrairement à `subtle`). */
export function randomIndex(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % max;
}

export function generatePassword(length: number, sets: Charset[], excludeAmbiguous: boolean) {
  if (!sets.length) throw new ToolError('noCharset');
  if (!Number.isInteger(length) || length < Math.max(4, sets.length) || length > 256) throw new ToolError('invalidLength');
  const chars = sets.map((s) => (excludeAmbiguous ? CHARSETS[s].replace(AMBIGUOUS, '') : CHARSETS[s]));
  const pool = chars.join('');
  // Tirage uniforme, rejeté tant qu'un jeu demandé manque : pas de biais de placement.
  let value: string;
  do value = Array.from({ length }, () => pool[randomIndex(pool.length)]).join('');
  while (!chars.every((set) => [...value].some((c) => set.includes(c))));
  return { value, entropy: length * Math.log2(pool.length) };
}

export function generatePassphrase(words: number, separator: string, list: readonly string[]) {
  if (!Number.isInteger(words) || words < 3 || words > 24) throw new ToolError('invalidLength');
  return { value: Array.from({ length: words }, () => list[randomIndex(list.length)]).join(separator), entropy: words * Math.log2(list.length) };
}
