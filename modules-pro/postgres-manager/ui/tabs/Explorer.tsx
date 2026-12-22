import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import SqlEditor from '../components/SqlEditor';
import ResultTable from '../components/ResultTable';
import { base, enc, errText, fmtBytes, fmtNum, post, useAction, type QueryResult, type Relation, type SchemaObjects, type TableDetail } from '../usePostgres';

const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;
type Section = 'relations' | 'indexes' | 'functions';

function Tree({ instanceId, database, onPick }: { instanceId: string; database: string; onPick: (schema: string, rel: Relation) => void }) {
  const { t } = useTranslation('mod:postgres-manager');
  const [schemas, setSchemas] = useState<string[]>([]);
  const [open, setOpen] = useState<Record<string, SchemaObjects | 'loading' | 'error'>>({});
  const [section, setSection] = useState<Section>('relations');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setSchemas([]); setOpen({}); setErr(null);
    apiFetch<{ schemas: string[] }>(`${base(instanceId)}/databases/${enc(database)}/schemas`).then((r) => setSchemas(r.schemas), (e: { message?: string }) => setErr(e?.message ?? 'error'));
  }, [instanceId, database]);

  const toggle = (name: string) => {
    if (open[name]) { setOpen(({ [name]: _gone, ...rest }) => rest); return; }
    setOpen((o) => ({ ...o, [name]: 'loading' }));
    apiFetch<SchemaObjects>(`${base(instanceId)}/databases/${enc(database)}/schemas/${enc(name)}`).then(
      (r) => setOpen((o) => ({ ...o, [name]: r })), () => setOpen((o) => ({ ...o, [name]: 'error' })));
  };

  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="pg-tree">
      <div role="group" aria-label={t('sql.sections')} className="flex gap-1">
        {(['relations', 'indexes', 'functions'] as Section[]).map((k) => <Button key={k} type="button" aria-pressed={section === k} variant={section === k ? 'primary' : 'ghost'} onClick={() => setSection(k)}>{t(`sql.section.${k}`)}</Button>)}
      </div>
      {err && <p role="alert" className="text-hud-danger">{t(`errors.${err}`, { defaultValue: err })}</p>}
      <ul className="flex flex-col gap-0.5">
        {schemas.map((s) => {
          const o = open[s];
          return (
            <li key={s}>
              <button type="button" className="flex w-full items-center gap-1 text-left text-hud-primary hover:underline" aria-expanded={!!o} onClick={() => toggle(s)} data-testid="pg-schema">{o ? '▾' : '▸'} {s}</button>
              {o === 'loading' && <p className="ml-4 text-xs text-hud-muted">{t('loading')}</p>}
              {o === 'error' && <p className="ml-4 text-xs text-hud-danger">{t('loadError')}</p>}
              {o && typeof o === 'object' && (
                <ul className="ml-4 flex flex-col gap-0.5 border-l border-hud-border pl-2">
                  {section === 'relations' && o.relations.map((r) => (
                    <li key={r.name}><button type="button" className="w-full truncate text-left hover:text-hud-primary" onClick={() => onPick(s, r)} data-testid="pg-relation" title={r.name}>
                      <span className="mr-1 text-xs text-hud-muted">{t(`sql.kind.${r.kind}`)}</span>{r.name}</button></li>))}
                  {section === 'indexes' && o.indexes.map((i) => <li key={i.name} className="truncate text-xs text-hud-muted" title={i.def}>{i.name} <span className="text-hud-text">({i.table})</span></li>)}
                  {section === 'functions' && o.functions.map((f, k) => <li key={`${f.name}-${k}`} className="truncate text-xs text-hud-muted" title={`${f.name}(${f.args})`}>{f.name}({f.args}) <span className="text-hud-text">{f.lang}</span></li>)}
                  {((section === 'relations' && !o.relations.length) || (section === 'indexes' && !o.indexes.length) || (section === 'functions' && !o.functions.length)) && <li className="text-xs text-hud-muted">{t('sql.empty')}</li>}
                </ul>)}
            </li>);
        })}
      </ul>
    </div>
  );
}

function Detail({ instanceId, database, schema, rel, onSelect }: { instanceId: string; database: string; schema: string; rel: Relation; onSelect: () => void }) {
  const { t } = useTranslation('mod:postgres-manager');
  const [detail, setDetail] = useState<TableDetail | null>(null);
  const [preview, setPreview] = useState<QueryResult | null>(null);
  const [page, setPage] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const path = `${base(instanceId)}/databases/${enc(database)}/schemas/${enc(schema)}/tables/${enc(rel.name)}`;

  useEffect(() => {
    setDetail(null); setPreview(null); setPage(0); setErr(null);
    apiFetch<TableDetail>(path).then(setDetail, (e: { message?: string }) => setErr(e?.message ?? 'error'));
  }, [path]);
  const loadPreview = useCallback((p: number) => {
    setPage(p);
    apiFetch<QueryResult>(`${path}/preview?page=${p}`).then(setPreview, (e: { message?: string }) => setErr(e?.message ?? 'error'));
  }, [path]);

  return (
    <HudPanel title={`${schema}.${rel.name}`} actions={<Button type="button" onClick={onSelect} data-testid="pg-insert-select">{t('sql.insertSelect')}</Button>}>
      <div className="flex flex-col gap-3 p-3" data-testid="pg-detail">
        {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
        {detail && (
          <>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <div><dt className="text-hud-muted">{t('sql.estRows')}</dt><dd className="tabular-nums">{fmtNum(detail.estRows)}</dd></div>
              <div><dt className="text-hud-muted">{t('sql.tableSize')}</dt><dd className="tabular-nums">{fmtBytes(detail.tableBytes, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('sql.indexSize')}</dt><dd className="tabular-nums">{fmtBytes(detail.indexBytes, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('sql.totalSize')}</dt><dd className="tabular-nums">{fmtBytes(detail.totalBytes, t)}</dd></div>
            </dl>
            <table className="w-full text-sm" data-testid="pg-columns">
              <thead><tr className="text-left text-hud-muted"><th>#</th><th>{t('sql.column')}</th><th>{t('sql.type')}</th><th>{t('sql.nullable')}</th><th>{t('sql.default')}</th><th>{t('sql.keys')}</th></tr></thead>
              <tbody>
                {detail.columns.map((c) => (
                  <tr key={c.pos} className="border-t border-hud-border/50">
                    <td className="tabular-nums text-hud-muted">{c.pos}</td><td className="font-medium">{c.name}</td><td className="font-mono text-xs">{c.type}</td>
                    <td>{c.nullable ? t('yes') : t('no')}</td><td className="max-w-48 truncate font-mono text-xs text-hud-muted" title={c.default ?? ''}>{c.default ?? '—'}</td>
                    <td>{c.primary && <span className="rounded border border-hud-accent px-1 text-[10px] text-hud-primary">PK</span>}{detail.constraints.some((k) => k.type === 'foreign' && k.def.includes(`(${c.name})`)) && <span className="ml-1 rounded border border-hud-border px-1 text-[10px]">FK</span>}</td>
                  </tr>))}
              </tbody>
            </table>
            {detail.constraints.length > 0 && <ul className="flex flex-col gap-0.5 text-xs text-hud-muted">{detail.constraints.map((k) => <li key={k.name}><span className="text-hud-text">{k.name}</span> · {t(`sql.constraint.${k.type}`, { defaultValue: k.type })} · {k.def}</li>)}</ul>}
            {detail.indexes.length > 0 && <ul className="flex flex-col gap-0.5 text-xs text-hud-muted">{detail.indexes.map((i) => <li key={i.name} title={i.def}><span className="text-hud-text">{i.name}</span> · {fmtBytes(i.bytes, t)}{i.primary ? ` · PK` : i.unique ? ` · ${t('sql.unique')}` : ''}</li>)}</ul>}
          </>)}
        {rel.kind !== 'foreign' && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Button type="button" onClick={() => loadPreview(0)} data-testid="pg-preview">{t('sql.preview')}</Button>
              {preview && <>
                <Button type="button" disabled={page === 0} onClick={() => loadPreview(page - 1)}>{t('sql.prev')}</Button>
                <span className="text-xs text-hud-muted">{t('sql.pageN', { page: page + 1 })}</span>
                <Button type="button" disabled={preview.rows.length < (preview.pageSize ?? 100)} onClick={() => loadPreview(page + 1)}>{t('sql.next')}</Button></>}
            </div>
            {preview && <ResultTable result={preview} name={`${schema}.${rel.name}-${page + 1}`} />}
          </div>)}
      </div>
    </HudPanel>
  );
}

export default function Explorer({ instanceId, database, allowWrite, isAdmin }: { instanceId: string; database: string; allowWrite: boolean; isAdmin: boolean }) {
  const { t } = useTranslation('mod:postgres-manager');
  const [sql, setSql] = useState('SELECT version();');
  const [result, setResult] = useState<QueryResult | null>(null);
  const [picked, setPicked] = useState<{ schema: string; rel: Relation } | null>(null);
  const { run, busy, error } = useAction();
  const blocked = allowWrite && !isAdmin;

  useEffect(() => { setPicked(null); setResult(null); }, [database, instanceId]);
  const exec = () => {
    if (!sql.trim() || blocked) return;
    void run(() => post<QueryResult>(`${base(instanceId)}/query`, { sql, database })).then((r) => { if (r) setResult(r); });
  };

  return (
    <div className="grid min-h-0 gap-3 md:grid-cols-[16rem_1fr]" data-testid="pg-explorer">
      <HudPanel title={database}><div className="max-h-[32rem] overflow-auto p-3"><Tree instanceId={instanceId} database={database} onPick={(schema, rel) => setPicked({ schema, rel })} /></div></HudPanel>
      <div className="flex min-w-0 flex-col gap-3">
        <HudPanel title={t('sql.console')} actions={
          <span className={`rounded border px-2 py-0.5 text-xs font-medium ${allowWrite ? 'border-hud-warn text-hud-warn' : 'border-hud-ok text-hud-ok'}`} data-testid="pg-mode">{allowWrite ? t('mode.readWrite') : t('mode.readOnly')}</span>}>
          <div className="flex flex-col gap-2 p-3">
            <p className={`text-xs ${allowWrite ? 'text-hud-warn' : 'text-hud-ok'}`}>{!allowWrite ? t('sql.readOnlyHint') : isAdmin ? t('sql.writeHint') : t('sql.writeForbidden')}</p>
            <SqlEditor value={sql} onChange={setSql} onRun={exec} label={t('sql.editor')} />
            <div className="flex items-center gap-2">
              <Button type="button" variant="primary" disabled={busy || !sql.trim() || blocked} onClick={exec} data-testid="pg-run">{busy ? t('sql.running') : t('sql.run')}</Button>
              <span className="text-xs text-hud-muted">{t('sql.limits')}</span>
            </div>
            {error && <p role="alert" className="text-sm text-hud-danger" data-testid="pg-query-error">{errText(t, error)}</p>}
            {result && <ResultTable result={result} name={`query-${database}`} />}
          </div>
        </HudPanel>
        {picked && <Detail key={`${database}.${picked.schema}.${picked.rel.name}`} instanceId={instanceId} database={database} schema={picked.schema} rel={picked.rel}
          onSelect={() => setSql(`SELECT * FROM ${quote(picked.schema)}.${quote(picked.rel.name)} LIMIT 100;`)} />}
      </div>
    </div>
  );
}
