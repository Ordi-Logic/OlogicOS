import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fmtBytes, fmtEta, fmtPct, fmtSpeed, type SortKey, type Torrent, type View } from '../useQbit';

const ROW_H = 32;
const OVERSCAN = 8;
const COLS: { key: SortKey; right: boolean }[] = [
  { key: 'size', right: true }, { key: 'progress', right: false }, { key: 'dlspeed', right: true }, { key: 'upspeed', right: true }, { key: 'ratio', right: true }, { key: 'eta', right: true },
];
const GRID = 'grid grid-cols-[2rem_minmax(8rem,1fr)_5rem_8rem_6rem_6rem_4rem_5rem] items-center gap-2 px-2';

/** Tableau fenêtré (seules les lignes visibles sont rendues) : reste fluide avec des milliers de torrents. */
export default function TorrentTable({ rows, view, selected, inspected, onSort, onSelect, onToggleAll, onInspect }: {
  rows: Torrent[]; view: View; selected: Set<string>; inspected: string | null;
  onSort: (k: SortKey) => void; onSelect: (hash: string) => void; onToggleAll: () => void; onInspect: (hash: string) => void;
}) {
  const { t, i18n } = useTranslation('mod:qbittorrent');
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const start = Math.max(0, Math.floor(scroll / ROW_H) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scroll + height) / ROW_H) + OVERSCAN);
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.hash));
  const arrow = (k: SortKey) => (view.sort === k ? (view.dir === 'asc' ? ' ▲' : ' ▼') : '');
  const ariaSort = (k: SortKey) => (view.sort === k ? (view.dir === 'asc' ? 'ascending' : 'descending') : 'none');

  return (
    <div role="table" aria-label={t('table.label')} aria-rowcount={rows.length + 1} className="flex min-h-0 flex-1 flex-col text-sm" data-testid="qbit-table">
      <div role="row" className={`${GRID} border-b border-hud-border py-1 text-xs text-hud-muted`}>
        <span role="columnheader"><input type="checkbox" aria-label={t('table.selectAll')} checked={allSelected} onChange={onToggleAll} /></span>
        <button type="button" role="columnheader" aria-sort={ariaSort('name')} className="text-left hover:text-hud-primary" onClick={() => onSort('name')}>{t('columns.name')}{arrow('name')}</button>
        {COLS.map((c) => (
          <button key={c.key} type="button" role="columnheader" aria-sort={ariaSort(c.key)} className={`hover:text-hud-primary ${c.right ? 'text-right' : 'text-left'}`} onClick={() => onSort(c.key)}>{t(`columns.${c.key}`)}{arrow(c.key)}</button>
        ))}
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto" data-testid="qbit-scroll"
        ref={(el) => { if (el && el.clientHeight && el.clientHeight !== height) setHeight(el.clientHeight); }}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
      >
        {rows.length === 0 ? <p className="p-3 text-hud-muted">{t('table.empty')}</p> : (
          <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
            {rows.slice(start, end).map((r, i) => (
              <div
                key={r.hash} role="row" aria-selected={selected.has(r.hash)} data-testid="qbit-row"
                style={{ position: 'absolute', top: (start + i) * ROW_H, height: ROW_H, left: 0, right: 0 }}
                className={`${GRID} cursor-pointer border-b border-hud-border/40 ${inspected === r.hash ? 'bg-hud-accent/20' : 'hover:bg-hud-accent/10'}`}
                onClick={() => onInspect(r.hash)}
              >
                <span role="cell" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={t('table.select', { name: r.name })} checked={selected.has(r.hash)} onChange={() => onSelect(r.hash)} /></span>
                <span role="cell" className="truncate" title={r.name}>{r.name}<span className="ml-2 text-xs text-hud-muted">{t(`states.${r.state}`, { defaultValue: r.state })}</span></span>
                <span role="cell" className="text-right tabular-nums">{fmtBytes(r.size, i18n.language)}</span>
                <span role="cell" className="flex items-center gap-1">
                  <span role="progressbar" aria-label={r.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(r.progress * 100)} className="h-1.5 flex-1 overflow-hidden rounded-full bg-hud-border/60">
                    <span className="block h-full rounded-full bg-hud-accent" style={{ width: `${Math.round(r.progress * 100)}%` }} />
                  </span>
                  <span className="w-12 text-right text-xs tabular-nums">{fmtPct(r.progress, i18n.language)}</span>
                </span>
                <span role="cell" className="text-right tabular-nums">{fmtSpeed(r.dlspeed, i18n.language)}</span>
                <span role="cell" className="text-right tabular-nums">{fmtSpeed(r.upspeed, i18n.language)}</span>
                <span role="cell" className="text-right tabular-nums">{r.ratio.toLocaleString(i18n.language, { maximumFractionDigits: 2 })}</span>
                <span role="cell" className="text-right tabular-nums">{r.progress >= 1 ? '—' : fmtEta(r.eta)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
