import { createPortal } from 'react-dom';
import { useEffect, useState } from 'react';
import './print.css';
import type { Doc, DocBlock, MdBlock, MdSeg } from './types';

type DataBlock = Extract<DocBlock, { kind: 'data-table' }>;
/** Tableau groupé d'une section « base de données » : un nouveau <table> à chaque saut de page entre groupes. */
export function DataTable({ b, noData }: { b: DataBlock; noData: string }) {
  const notes = b.notes.map((n, i) => <p key={i} className="rb-note rb-warn">{n}</p>);
  if (b.empty) return <>{notes}<p className="rb-note">{noData}</p></>;
  const chunks: DataBlock['rows'][] = [[]];
  for (const r of b.rows) { if (r.t === 'group' && r.pageBreak) chunks.push([]); chunks[chunks.length - 1]!.push(r); }
  const total = b.columns.reduce((a, c) => a + c.width, 0);
  const al = (i: number) => `rb-al-${b.columns[i]?.align ?? 'left'}`;
  return <>{notes}{chunks.map((rows, k) => (
    <table key={k} className={`rb-data${k ? ' rb-brk' : ''}`}>
      <colgroup>{b.columns.map((c, i) => <col key={i} style={{ width: `${(c.width / total) * 100}%` }} />)}</colgroup>
      <thead><tr>{b.columns.map((c, i) => <th key={i} className={al(i)}>{c.label}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => {
        if (r.t === 'group') return <tr key={i} className={`rb-grp rb-l${r.level}`}><td colSpan={b.columns.length}>{r.text}</td></tr>;
        if (r.t === 'row') return <tr key={i}>{r.cells.map((c, j) => <td key={j} className={`${al(j)}${c.tone ? ` rb-${c.tone}` : ''}`}>{c.text}</td>)}</tr>;
        return <tr key={i} className={r.t === 'total' ? 'rb-tot' : 'rb-sub-row'}><td colSpan={r.span}>{r.label}</td>{r.cells.map((c, j) => <td key={j} className={al(r.span + j)}>{c}</td>)}</tr>;
      })}</tbody>
    </table>
  ))}</>;
}

const seg = (s: MdSeg, k: number) => (s.b ? <strong key={k}>{s.text}</strong> : s.i ? <em key={k}>{s.text}</em> : s.c ? <code key={k}>{s.text}</code> : <span key={k}>{s.text}</span>);
function Md({ blocks }: { blocks: MdBlock[] }) {
  return <>{blocks.map((b, i) => (b.t === 'h' ? <h4 key={i}>{b.segs.map(seg)}</h4> : b.t === 'ul' ? <ul key={i}>{b.items.map((it, j) => <li key={j}>{it.map(seg)}</li>)}</ul> : <p key={i}>{b.segs.map(seg)}</p>))}</>;
}

function Chart({ b }: { b: Extract<DocBlock, { kind: 'chart' }> }) {
  const g = b.geo;
  return (
    <div className="rb-chart">
      <svg viewBox={`0 0 ${g.width} ${g.height}`} role="img" aria-label={b.title}>
        {b.yLabels.map((l, i) => <g key={i}><line className="rb-grid" x1={g.plot.x} x2={g.plot.x + g.plot.w} y1={g.yTicks[i].y} y2={g.yTicks[i].y} /><text className="rb-axis" x={g.plot.x - 4} y={g.yTicks[i].y + 3} textAnchor="end">{l.text}</text></g>)}
        {b.xLabels.map((l, i) => <text key={i} className="rb-axis" x={l.x} y={g.height - 6} textAnchor="middle">{l.text}</text>)}
        {g.lines.flatMap((l) => l.segments.map((s, k) => (s.length === 1
          ? <circle key={`${l.index}-${k}`} className={`rb-s${(l.index % 6) + 1}`} cx={s[0][0]} cy={s[0][1]} r={1.6} fill="currentColor" stroke="none" />
          : <polyline key={`${l.index}-${k}`} className={`rb-s${(l.index % 6) + 1}`} points={s.map((p) => p.join(',')).join(' ')} fill="none" strokeWidth={1.5} strokeLinejoin="round" />)))}
      </svg>
      <div className="rb-legend">{b.legend.map((l, i) => <div key={i}><span className={`rb-s${(i % 6) + 1}`}>■</span> {l.label}{l.unit ? ` (${l.unit})` : ''} — min {l.min} · avg {l.avg} · max {l.max} · last {l.last}{l.error ? ' ⚠' : ''}</div>)}</div>
      {b.partial && <p className="rb-note">{b.partial}</p>}
    </div>
  );
}

function Block({ b, t }: { b: DocBlock; t: Doc['meta']['t'] }) {
  let body;
  switch (b.kind) {
    case 'unavailable': body = <div className="rb-unavail" data-testid="rb-unavailable">{b.message}</div>; break;
    case 'text': body = <><Md blocks={b.md} />{b.ai && <div className="rb-ai"><small>{b.ai.label}</small><Md blocks={b.ai.md} /></div>}</>; break;
    case 'kpi': body = <div className="rb-kpis">{b.items.map((i, k) => <div key={k} className="rb-kpi"><b className={i.unavailable ? 'rb-warn' : ''}>{i.value}</b><span>{i.label}</span></div>)}</div>; break;
    case 'table': body = b.rows.length
      ? <><table><thead><tr>{b.columns.map((c, i) => <th key={i}>{c.label}</th>)}</tr></thead><tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={c.tone ? `rb-${c.tone}` : undefined}>{c.text}</td>)}</tr>)}</tbody></table>{b.note && <p className="rb-note">{b.note}</p>}</>
      : <p className="rb-note">{t.noData}</p>; break;
    case 'data-table': body = <DataTable b={b} noData={t.noData} />; break;
    case 'chart': body = <Chart b={b} />; break;
    case 'alerts': body = !b.total ? <p className="rb-note">{t.none}</p> : (
      <><table><thead><tr><th>Module</th><th>{t.severity.warning}</th><th>{t.severity.error}</th><th>{t.severity.critical}</th></tr></thead><tbody>{b.groups.map((g) => <tr key={g.moduleId}><td>{g.moduleId}</td><td>{g.counts.warning}</td><td>{g.counts.error}</td><td>{g.counts.critical}</td></tr>)}</tbody></table>
        {b.groups.map((g) => <div key={g.moduleId}><h4>{g.moduleId}</h4><table><tbody>{g.events.map((e, i) => <tr key={i}><td>{e.ts}</td><td>{e.type}</td><td className={`rb-${e.tone}`}>{e.severity}</td></tr>)}</tbody></table></div>)}</>
    ); break;
  }
  return <section id={`rb-s-${b.id}`}><h2>{b.n}. {b.title}</h2>{body}</section>;
}

/** Document « papier » : fidèle à l'export HTML/PDF (même modèle de rendu calculé côté serveur). */
export function Paper({ doc }: { doc: Doc }) {
  const { meta, blocks } = doc; const t = meta.t;
  return (
    <article className={`rb-paper rb-${meta.orientation}`} data-testid="rb-paper" lang={meta.lang}>
      <header className="rb-cover">
        {meta.logo ? <img className="rb-logo" alt="" src={meta.logo} /> : (
          <svg className="rb-logo" viewBox="0 0 40 40" role="img" aria-label="OlogicOS"><circle cx="20" cy="20" r="16" fill="none" strokeWidth="4" className="rb-s1" /><circle cx="20" cy="20" r="6" fill="currentColor" className="rb-s1" /></svg>
        )}
        <div>
          <h1>{meta.title}</h1>
          {meta.subtitle && <p className="rb-sub">{meta.subtitle}</p>}
          <p className="rb-meta">{meta.organization} — {t.period} : {meta.periodText} — {t.generated} {meta.generatedAt}{meta.generatedBy ? ` ${t.by} ${meta.generatedBy}` : ''}</p>
        </div>
      </header>
      {meta.toc && <nav><strong>{t.toc}</strong><ol>{blocks.map((b) => <li key={b.id}>{b.title}</li>)}</ol></nav>}
      {blocks.map((b) => <Block key={b.id} b={b} t={t} />)}
      <footer>{t.archive} {meta.archiveId} — {meta.organization}</footer>
    </article>
  );
}

/** Copie destinée à l'impression, montée au niveau de <body> (hors fenêtres WebOS) + @page selon format/orientation. */
export function PrintPortal({ doc }: { doc: Doc }) {
  const [root] = useState(() => { const r = document.createElement('div'); r.id = 'rb-print-root'; return r; });
  useEffect(() => { document.body.appendChild(root); return () => { root.remove(); }; }, [root]);
  return createPortal(<><style>{`@page{size:${doc.meta.format} ${doc.meta.orientation};margin:14mm}`}</style><Paper doc={doc} /></>, root);
}
