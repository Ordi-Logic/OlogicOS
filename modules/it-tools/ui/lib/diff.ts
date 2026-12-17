import { diffLines } from 'diff';
import { ToolError } from './cidr';

export interface DiffRow { kind: 'same' | 'add' | 'del' | 'change'; left: string | null; right: string | null; leftNo: number | null; rightNo: number | null }
export interface UnifiedRow { kind: 'same' | 'add' | 'del'; text: string }

const lines = (v: string) => { const l = v.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };

export function computeDiff(a: string, b: string): { unified: UnifiedRow[]; split: DiffRow[] } {
  const nl = (s: string) => (s && !s.endsWith('\n') ? `${s}\n` : s);
  const changes = diffLines(nl(a.replace(/\r\n/g, '\n')), nl(b.replace(/\r\n/g, '\n')), { timeout: 2000 });
  if (!changes) throw new ToolError('diffTooLarge');
  const unified: UnifiedRow[] = [];
  const split: DiffRow[] = [];
  let ln = 0, rn = 0;
  let dels: string[] = [], adds: string[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      const l = i < dels.length ? dels[i] : null, r = i < adds.length ? adds[i] : null;
      split.push({ kind: l !== null && r !== null ? 'change' : l !== null ? 'del' : 'add', left: l, right: r, leftNo: l !== null ? ++ln : null, rightNo: r !== null ? ++rn : null });
    }
    dels = []; adds = [];
  };
  for (const c of changes) {
    const kind = c.added ? 'add' : c.removed ? 'del' : 'same';
    for (const text of lines(c.value)) {
      unified.push({ kind, text });
      if (kind === 'add') adds.push(text);
      else if (kind === 'del') dels.push(text);
      else { flush(); split.push({ kind, left: text, right: text, leftNo: ++ln, rightNo: ++rn }); }
    }
  }
  flush();
  return { unified, split };
}
