export interface RegexMatch { index: number; end: number; text: string; groups: { name: string; value: string | null }[] }
export type RegexResult = { ok: true; matches: RegexMatch[]; truncated: boolean } | { ok: false; error: string };

const MAX_MATCHES = 1000;

export function runRegex(pattern: string, flags: string, text: string): RegexResult {
  let re: RegExp;
  try { re = new RegExp(pattern, flags); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  const matches: RegexMatch[] = [];
  const push = (m: RegExpExecArray) => {
    const names = Object.entries(m.groups ?? {});
    matches.push({
      index: m.index, end: m.index + m[0].length, text: m[0],
      groups: [
        ...m.slice(1).map((v, i) => ({ name: String(i + 1), value: v ?? null })),
        ...names.map(([name, v]) => ({ name, value: v ?? null })),
      ],
    });
  };
  if (!re.global) { const m = re.exec(text); if (m) push(m); return { ok: true, matches, truncated: false }; }
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (matches.length >= MAX_MATCHES) return { ok: true, matches, truncated: true };
    push(m);
    if (m[0] === '') re.lastIndex++; // correspondance vide : avancer pour ne pas boucler
  }
  return { ok: true, matches, truncated: false };
}
