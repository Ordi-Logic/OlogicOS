// Générateur de balise <ol-data> : formulaire guidé → balise à copier ; génération 100 % locale, essai optionnel via le serveur (20 lignes max).
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass } from '@ologicos/sdk';
import { base } from './api';
import { attr, buildWhere, COND_OPS, type Cond, type DbDef } from './data-types';

export function TagGenerator({ dbs }: { dbs: DbDef[] }) {
  const { t } = useTranslation('mod:web-server');
  const usable = dbs.filter((d) => d.alias && d.tables.length);
  const [alias, setAlias] = useState('');
  const [table, setTable] = useState('');
  const [cols, setCols] = useState<string[] | null>(null); // null = toutes
  const [conds, setConds] = useState<Cond[]>([]);
  const [orderCol, setOrderCol] = useState('');
  const [desc, setDesc] = useState(false);
  const [offset, setOffset] = useState('0');
  const [limit, setLimit] = useState('20');
  const [one, setOne] = useState(false);
  const [varName, setVarName] = useState('data');
  const [cache, setCache] = useState('');
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [params, setParams] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const db = usable.find((d) => d.alias === alias) ?? usable[0];
  const tb = db?.tables.find((x) => x.name === table) ?? db?.tables[0];
  const selected = cols ?? tb?.columns ?? [];
  const where = buildWhere(conds);
  const qParams = useMemo(() => {
    const names = [...where.matchAll(/:q\.([A-Za-z_][A-Za-z0-9_-]*)/g)].map((m) => m[1]);
    for (const v of [offset, limit]) if (v.startsWith(':q.')) names.push(v.slice(3));
    return [...new Set(names)];
  }, [where, offset, limit]);

  const tag = useMemo(() => {
    if (!db || !tb) return '';
    const a: string[] = [];
    if (usable.length > 1) a.push(`source="${attr(db.alias ?? '')}"`);
    a.push(`table="${attr(tb.name)}"`);
    if (where) a.push(`where="${attr(where)}"`);
    if (cols && cols.length && cols.length < tb.columns.length) a.push(`fields="${attr(cols.join(','))}"`);
    if (orderCol) a.push(`order="${desc ? '-' : ''}${attr(orderCol)}"`);
    if (offset && offset !== '0') a.push(`offset="${attr(offset)}"`);
    if (one) a.push('one="true"'); else if (limit) a.push(`limit="${attr(limit)}"`);
    a.push(`var="${attr(varName || 'data')}"`);
    if (cache && Number(cache) > 0) a.push(`cache="${attr(cache)}"`);
    for (const q of qParams) if (defaults[q]) a.push(`default.${q}="${attr(defaults[q])}"`);
    return `<ol-data ${a.join(' ')} />`;
  }, [db, tb, usable.length, where, cols, orderCol, desc, offset, limit, one, varName, cache, qParams, defaults]);

  if (!usable.length) return <p className="text-xs text-hud-muted" data-testid="ws-taggen-empty">{t('settings.data.gen.needDb')}</p>;

  const copy = async () => { try { await navigator.clipboard.writeText(tag); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { setErr(t('settings.data.gen.copyFailed')); } };
  const test = async () => {
    setErr(null); setResult(null);
    const p: Record<string, string> = {};
    for (const l of params.split('\n')) { const i = l.indexOf('='); if (i > 0) p[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
    try { const r = await apiFetch<{ html: string }>(`${base}/data/test`, { method: 'POST', json: { db, tag, params: p } }); setResult(r.html); }
    catch (e) { setErr(e instanceof ApiError ? t(`errors.${e.message}`, { defaultValue: e.message }) : t('errors.FAILED')); }
  };
  const setCond = (i: number, patch: Partial<Cond>) => setConds(conds.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const small = `${inputClass} text-xs`;

  return (
    <div className="flex flex-col gap-2" data-testid="ws-taggen">
      <p className="hud-label">{t('settings.data.gen.title')}</p>
      <p className="text-xs text-hud-muted">{t('settings.data.gen.hint')}</p>
      <div className="grid grid-cols-2 gap-2">
        {usable.length > 1 && (
          <label className="flex flex-col gap-1 text-sm">{t('settings.data.alias')}
            <select className={inputClass} value={db.alias} onChange={(e) => { setAlias(e.target.value); setTable(''); setCols(null); setConds([]); }}>{usable.map((d) => <option key={d.alias} value={d.alias}>{d.alias}</option>)}</select>
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">{t('settings.data.gen.table')}
          <select className={inputClass} value={tb?.name ?? ''} onChange={(e) => { setTable(e.target.value); setCols(null); setConds([]); setOrderCol(''); }} data-testid="ws-taggen-table">{db.tables.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}</select>
        </label>
      </div>
      {tb && (
        <>
          <div className="flex flex-col gap-1 text-sm">{t('settings.data.gen.columns')}
            <div className="flex flex-wrap gap-x-3 gap-y-1">{tb.columns.map((c) => <label key={c} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={selected.includes(c)} onChange={() => setCols(selected.includes(c) ? selected.filter((x) => x !== c) : [...selected, c])} />{c}</label>)}</div>
          </div>
          <div className="flex flex-col gap-1 text-sm">{t('settings.data.gen.filter')}
            {conds.map((c, i) => (
              <div key={i} className="flex flex-wrap items-center gap-1">
                <select className={small} value={c.col} onChange={(e) => setCond(i, { col: e.target.value })}>{tb.columns.map((x) => <option key={x} value={x}>{x}</option>)}</select>
                <select className={small} value={c.op} onChange={(e) => setCond(i, { op: e.target.value })}>{COND_OPS.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                {!c.op.startsWith('IS') && <input className={small} value={c.value} placeholder={t('settings.data.gen.valueHint')} onChange={(e) => setCond(i, { value: e.target.value })} />}
                <Button onClick={() => setConds(conds.filter((_, k) => k !== i))}>×</Button>
              </div>
            ))}
            <div><Button onClick={() => setConds([...conds, { col: tb.columns[0], op: '=', value: '' }])}>{t('settings.data.gen.addCond')}</Button></div>
          </div>
          {qParams.length > 0 && (
            <div className="flex flex-col gap-1 text-sm">{t('settings.data.gen.defaults')}
              {qParams.map((q) => <label key={q} className="flex items-center gap-2 text-xs"><code>:q.{q}</code><input className={small} value={defaults[q] ?? ''} onChange={(e) => setDefaults({ ...defaults, [q]: e.target.value })} /></label>)}
            </div>
          )}
          <div className="grid grid-cols-4 gap-2">
            <label className="flex flex-col gap-1 text-sm">{t('settings.data.gen.order')}
              <select className={inputClass} value={orderCol} onChange={(e) => setOrderCol(e.target.value)}><option value="">—</option>{tb.columns.map((x) => <option key={x} value={x}>{x}</option>)}</select>
            </label>
            <label className="flex items-end gap-1 pb-1 text-sm"><input type="checkbox" checked={desc} onChange={(e) => setDesc(e.target.checked)} />{t('settings.data.gen.desc')}</label>
            <label className="flex flex-col gap-1 text-sm">{t('settings.data.gen.offset')}<input className={inputClass} value={offset} onChange={(e) => setOffset(e.target.value)} data-testid="ws-taggen-offset" /></label>
            <label className="flex flex-col gap-1 text-sm">{t('settings.data.gen.limit')}<input className={inputClass} value={limit} disabled={one} onChange={(e) => setLimit(e.target.value)} data-testid="ws-taggen-limit" /></label>
          </div>
          <p className="text-xs text-hud-muted">{t('settings.data.gen.rangeHint')}</p>
          <div className="grid grid-cols-3 gap-2">
            <label className="flex items-end gap-1 pb-1 text-sm"><input type="checkbox" checked={one} onChange={(e) => setOne(e.target.checked)} />{t('settings.data.gen.one')}</label>
            <label className="flex flex-col gap-1 text-sm">{t('settings.data.gen.var')}<input className={inputClass} value={varName} onChange={(e) => setVarName(e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))} /></label>
            <label className="flex flex-col gap-1 text-sm">{t('settings.data.gen.cache')}<input className={inputClass} type="number" min={0} max={300} value={cache} onChange={(e) => setCache(e.target.value)} /></label>
          </div>
          <label className="flex flex-col gap-1 text-sm">{t('settings.data.gen.result')}
            <textarea readOnly className={`${inputClass} h-20 font-mono text-xs`} value={tag} data-testid="ws-taggen-output" onFocus={(e) => e.target.select()} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={() => void copy()} data-testid="ws-taggen-copy">{copied ? t('settings.data.gen.copied') : t('settings.data.gen.copy')}</Button>
            <Button onClick={() => void test()}>{t('settings.data.gen.test')}</Button>
          </div>
          <label className="flex flex-col gap-1 text-xs">{t('settings.data.gen.testParams')}
            <textarea className={`${inputClass} h-12 font-mono text-xs`} value={params} onChange={(e) => setParams(e.target.value)} placeholder="status=open" />
          </label>
        </>
      )}
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      {result !== null && <pre className="max-h-48 overflow-auto rounded-md border border-hud-border p-2 text-xs" data-testid="ws-taggen-result">{result.replace(/^<script[^>]*>|<\/script>$/g, '')}</pre>}
    </div>
  );
}
