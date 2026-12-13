import { useState } from 'react';

type J = unknown;
const isObj = (v: J): v is Record<string, J> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Arbre JSON pliable (documents EJSON simples). Les valeurs sont rendues comme du texte : aucun HTML interprété. */
export default function JsonTree({ value, name, depth = 0 }: { value: J; name?: string; depth?: number }) {
  const [open, setOpen] = useState(depth < 1);
  const label = name !== undefined ? <span className="text-hud-muted">{name}: </span> : null;
  if (Array.isArray(value) || isObj(value)) {
    const entries: [string, J][] = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value);
    const brace = Array.isArray(value) ? ['[', ']'] : ['{', '}'];
    return (
      <div className="font-mono text-xs" style={{ marginLeft: depth ? 12 : 0 }}>
        <button type="button" className="text-left hover:text-hud-primary" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span aria-hidden="true">{open ? '▾' : '▸'} </span>{label}{brace[0]}{!open && ` … ${entries.length} `}{!open && brace[1]}
        </button>
        {open && <>{entries.map(([k, v]) => <JsonTree key={k} name={k} value={v} depth={depth + 1} />)}<div>{brace[1]}</div></>}
      </div>
    );
  }
  const tone = typeof value === 'number' ? 'text-hud-primary' : typeof value === 'boolean' ? 'text-hud-warn' : value === null ? 'text-hud-muted' : 'text-hud-ok';
  return <div className="font-mono text-xs" style={{ marginLeft: depth ? 12 : 0 }}>{label}<span className={tone}>{typeof value === 'string' ? JSON.stringify(value) : String(value)}</span></div>;
}
