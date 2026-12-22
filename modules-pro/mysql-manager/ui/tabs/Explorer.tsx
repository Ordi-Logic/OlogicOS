import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import SqlEditor from '../components/SqlEditor';
import ResultTable from '../components/ResultTable';
import { base, enc, errText, fmtBytes, fmtNum, post, useAction, type DbObjects, type QueryResult, type TableDetail } from '../useMysql';

const quote = (s: string) => `\`${s.replaceAll('`', '``')}\``;
interface Picked { database: string; name: string }

function Tree({ instanceId, databases, active, onPick }: { instanceId: string; databases: string[]; active: string; onPick: (p: Picked) => void }) {
  const { t } = useTranslation('mod:mysql-manager');
  const [open, setOpen] = useState<Record<string, DbObjects | 'loading' | 'error'>>({});
  useEffect(() => { setOpen({}); }, [instanceId]);

  const toggle = (name: string) => {
    if (open[name]) { setOpen(({ [name]: _gone, ...rest }) => rest); return; }
    setOpen((o) => ({ ...o, [name]: 'loading' }));
    apiFetch<DbObjects>(`${base(instanceId)}/databases/${enc(name)}/objects`).then(
      (r) => setOpen((o) => ({ ...o, [name]: r })), () => setOpen((o) => ({ ...o, [name]: 'error' })));
  };
  const group = (label: string, items: { name: string; hint?: string }[], onClick?: (name: string) => void, testId?: string) => items.length > 0 && (
    <li>
      <p className="text-[10px] uppercase tracking-wide text-hud-muted">{label} ({items.length})</p>
      <ul className="flex flex-col gap-0.5">
        {items.map((i) => (
          <li key={i.name} className="truncate">
            {onClick ? <button type="button" className="w-full truncate text-left hover:text-hud-primary" onClick={() => onClick(i.name)} data-testid={testId} title={i.name}>{i.name}</button>
              : <span className="text-xs text-hud-muted" title={i.name}>{i.name}{i.hint ? ` · ${i.hint}` : ''}</span>}
          </li>))}
      </ul>
    </li>);

  return (
    <ul className="flex flex-col gap-0.5 text-sm" data-testid="my-tree">
      {databases.map((d) => {
        const o = open[d];
        return (
          <li key={d}>
            <button type="button" className={`flex w-full items-center gap-1 text-left hover:underline ${d === active ? 'text-hud-primary' : 'text-hud-text'}`} aria-expanded={!!o} onClick={() => toggle(d)} data-testid="my-db-node">{o ? '▾' : '▸'} {d}</button>
            {o === 'loading' && <p className="ml-4 text-xs text-hud-muted">{t('loading')}</p>}
            {o === 'error' && <p className="ml-4 text-xs text-hud-danger">{t('loadError')}</p>}
            {o && typeof o === 'object' && (
              <ul className="ml-4 flex flex-col gap-1 border-l border-hud-border pl-2">
                {group(t('sql.tables'), o.tables, (name) => onPick({ database: d, name }), 'my-table')}
                {group(t('sql.views'), o.views, (name) => onPick({ database: d, name }), 'my-table')}
                {group(t('sql.routines'), o.routines.map((r) => ({ name: r.name, hint: r.type })))}
                {!o.tables.length && !o.views.length && !o.routines.length && <li className="text-xs text-hud-muted">{t('sql.empty')}</li>}
              </ul>)}
          </li>);
      })}
      {databases.length === 0 && <li className="text-xs text-hud-muted">{t('sql.empty')}</li>}
    </ul>
  );
}

function Detail({ instanceId, picked, onSelect }: { instanceId: string; picked: Picked; onSelect: () => void }) {
  const { t } = useTranslation('mod:mysql-manager');
  const [detail, setDetail] = useState<TableDetail | null>(null);
  const [preview, setPreview] = useState<QueryResult | null>(null);
  const [page, setPage] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const path = `${base(instanceId)}/databases/${enc(picked.database)}/tables/${enc(picked.name)}`;

  useEffect(() => {
    setDetail(null); setPreview(null); setPage(0); setErr(null);
    apiFetch<TableDetail>(path).then(setDetail, (e: { message?: string }) => setErr(e?.message ?? 'error'));
  }, [path]);
  const loadPreview = useCallback((p: number) => {
    setPage(p);
    apiFetch<QueryResult>(`${path}/preview?page=${p}`).then(setPreview, (e: { message?: string }) => setErr(e?.message ?? 'error'));
  }, [path]);
  const fkCols = new Set((detail?.foreignKeys ?? []).flatMap((f) => f.columns));

  return (
    <HudPanel title={`${picked.database}.${picked.name}`} actions={<Button type="button" onClick={onSelect} data-testid="my-insert-select">{t('sql.insertSelect')}</Button>}>
      <div className="flex flex-col gap-3 p-3" data-testid="my-detail">
        {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
        {detail && (
          <>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <div><dt className="text-hud-muted">{t('sql.engine')}</dt><dd>{detail.engine ?? '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('sql.estRows')}</dt><dd className="tabular-nums">{fmtNum(detail.rows)}</dd></div>
              <div><dt className="text-hud-muted">{t('sql.dataSize')}</dt><dd className="tabular-nums">{fmtBytes(detail.dataBytes, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('sql.indexSize')}</dt><dd className="tabular-nums">{fmtBytes(detail.indexBytes, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('sql.free')}</dt><dd className="tabular-nums">{fmtBytes(detail.freeBytes, t)}</dd></div>
            </dl>
            <table className="w-full text-sm" data-testid="my-columns">
              <thead><tr className="text-left text-hud-muted"><th>{t('sql.column')}</th><th>{t('sql.type')}</th><th>{t('sql.nullable')}</th><th>{t('sql.default')}</th><th>{t('sql.keys')}</th></tr></thead>
              <tbody>
                {detail.columns.map((c) => (
                  <tr key={c.name} className="border-t border-hud-border/50">
                    <td className="font-medium">{c.name}</td><td className="font-mono text-xs">{c.type}{c.extra ? ` · ${c.extra}` : ''}</td>
                    <td>{c.nullable ? t('yes') : t('no')}</td><td className="max-w-48 truncate font-mono text-xs text-hud-muted" title={c.default ?? ''}>{c.default ?? '—'}</td>
                    <td>{c.key === 'PRI' && <span className="rounded border border-hud-accent px-1 text-[10px] text-hud-primary">PK</span>}{fkCols.has(c.name) && <span className="ml-1 rounded border border-hud-border px-1 text-[10px]">FK</span>}{c.key === 'UNI' && <span className="ml-1 rounded border border-hud-border px-1 text-[10px]">UNI</span>}</td>
                  </tr>))}
              </tbody>
            </table>
            {detail.foreignKeys.length > 0 && <ul className="flex flex-col gap-0.5 text-xs text-hud-muted" data-testid="my-fks">{detail.foreignKeys.map((f) => (
              <li key={f.name}><span className="text-hud-text">{f.name}</span> · ({f.columns.join(', ')}) → {f.refDatabase}.{f.refTable} ({f.refColumns.join(', ')}){f.onDelete ? ` · ON DELETE ${f.onDelete}` : ''}</li>))}</ul>}
            {detail.indexes.length > 0 && <ul className="flex flex-col gap-0.5 text-xs text-hud-muted" data-testid="my-indexes">{detail.indexes.map((i) => (
              <li key={i.name}><span className="text-hud-text">{i.name}</span> · ({i.columns.join(', ')}) · {i.type}{i.primary ? ' · PK' : i.unique ? ` · ${t('sql.unique')}` : ''}</li>))}</ul>}
          </>)}
        {detail?.kind !== undefined && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Button type="button" onClick={() => loadPreview(0)} data-testid="my-preview">{t('sql.preview')}</Button>
              {preview && <>
                <Button type="button" disabled={page === 0} onClick={() => loadPreview(page - 1)}>{t('sql.prev')}</Button>
                <span className="text-xs text-hud-muted">{t('sql.pageN', { page: page + 1 })}</span>
                <Button type="button" disabled={!preview.hasMore} onClick={() => loadPreview(page + 1)}>{t('sql.next')}</Button></>}
            </div>
            {preview && <ResultTable result={preview} name={`${picked.database}.${picked.name}-${page + 1}`} />}
          </div>)}
      </div>
    </HudPanel>
  );
}

export default function Explorer({ instanceId, database, databases, onDatabase, allowWrite, isAdmin }: {
  instanceId: string; database: string; databases: string[]; onDatabase: (d: string) => void; allowWrite: boolean; isAdmin: boolean;
}) {
  const { t } = useTranslation('mod:mysql-manager');
  const [sql, setSql] = useState('SELECT VERSION();');
  const [result, setResult] = useState<QueryResult | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const { run, busy, error } = useAction();
  const blocked = allowWrite && !isAdmin;

  useEffect(() => { setPicked(null); setResult(null); }, [instanceId]);
  const exec = () => {
    if (!sql.trim() || blocked) return;
    void run(() => post<QueryResult>(`${base(instanceId)}/query`, { sql, ...(database ? { database } : {}) })).then((r) => { if (r) setResult(r); });
  };

  return (
    <div className="grid min-h-0 gap-3 md:grid-cols-[16rem_1fr]" data-testid="my-explorer">
      <HudPanel title={t('sql.schemas')}><div className="max-h-[32rem] overflow-auto p-3">
        <Tree instanceId={instanceId} databases={databases} active={database} onPick={(p) => { setPicked(p); onDatabase(p.database); }} />
      </div></HudPanel>
      <div className="flex min-w-0 flex-col gap-3">
        <HudPanel title={`${t('sql.console')}${database ? ` · ${database}` : ''}`} actions={
          <span className={`rounded border px-2 py-0.5 text-xs font-medium ${allowWrite ? 'border-hud-warn text-hud-warn' : 'border-hud-ok text-hud-ok'}`} data-testid="my-mode">{allowWrite ? t('mode.readWrite') : t('mode.readOnly')}</span>}>
          <div className="flex flex-col gap-2 p-3">
            <p className={`text-xs ${allowWrite ? 'text-hud-warn' : 'text-hud-ok'}`}>{!allowWrite ? t('sql.readOnlyHint') : isAdmin ? t('sql.writeHint') : t('sql.writeForbidden')}</p>
            <SqlEditor value={sql} onChange={setSql} onRun={exec} label={t('sql.editor')} />
            <div className="flex items-center gap-2">
              <Button type="button" variant="primary" disabled={busy || !sql.trim() || blocked} onClick={exec} data-testid="my-run">{busy ? t('sql.running') : t('sql.run')}</Button>
              <span className="text-xs text-hud-muted">{t('sql.limits')}</span>
            </div>
            {error && <p role="alert" className="text-sm text-hud-danger" data-testid="my-query-error">{errText(t, error)}</p>}
            {result && <ResultTable result={result} name={`query-${database || 'server'}`} />}
          </div>
        </HudPanel>
        {picked && <Detail key={`${picked.database}.${picked.name}`} instanceId={instanceId} picked={picked}
          onSelect={() => setSql(`SELECT * FROM ${quote(picked.database)}.${quote(picked.name)} LIMIT 100;`)} />}
      </div>
    </div>
  );
}
