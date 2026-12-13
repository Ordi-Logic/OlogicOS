import { useRef } from 'react';
import { highlight, type Kind } from '../sqlHighlight';

const TONE: Record<Kind, string> = { keyword: 'text-hud-primary', string: 'text-hud-ok', number: 'text-hud-warn', comment: 'text-hud-muted', ident: 'text-hud-text', plain: 'text-hud-text' };

/** Colore un texte SQL (lecture seule). */
export function SqlText({ sql, className = '' }: { sql: string; className?: string }) {
  return (
    <pre className={`whitespace-pre-wrap break-all font-mono text-xs ${className}`}>
      {highlight(sql).map((s, i) => <span key={i} className={TONE[s.kind]}>{s.text}</span>)}
    </pre>
  );
}

/** Éditeur : un <textarea> transparent superposé à une couche colorée de même géométrie (aucune dépendance externe). */
export default function SqlEditor({ value, onChange, onRun, label, rows = 8 }: { value: string; onChange: (v: string) => void; onRun?: () => void; label: string; rows?: number }) {
  const layer = useRef<HTMLPreElement>(null);
  const geometry = 'whitespace-pre font-mono text-sm leading-5 p-2 m-0 border-0';
  return (
    <div className="relative rounded-md border border-hud-border bg-hud-surface" style={{ height: `${rows * 1.25 + 1}rem` }}>
      <pre ref={layer} aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden ${geometry}`}>
        {highlight(value).map((s, i) => <span key={i} className={TONE[s.kind]}>{s.text}</span>)}{'\n'}
      </pre>
      <textarea
        aria-label={label} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={value} data-testid="pg-editor"
        className={`absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent text-transparent caret-hud-primary outline-none selection:bg-hud-accent/30 ${geometry}`}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => { if (layer.current) { layer.current.scrollTop = e.currentTarget.scrollTop; layer.current.scrollLeft = e.currentTarget.scrollLeft; } }}
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); onRun?.(); } }}
      />
    </div>
  );
}
