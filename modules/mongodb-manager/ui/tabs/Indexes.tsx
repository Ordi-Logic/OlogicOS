import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import CollectionPicker, { type Selected } from '../components/CollectionPicker';
import { base, del, enc, errText, fmtBytes, post, useAction, type IndexInfo } from '../useMongo';

export default function Indexes({ instanceId, selected, onSelect, canWrite }: { instanceId: string; selected: Selected | null; onSelect: (s: Selected | null) => void; canWrite: boolean }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const [indexes, setIndexes] = useState<IndexInfo[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [keys, setKeys] = useState('{ "field": 1 }');
  const [unique, setUnique] = useState(false);
  const [sparse, setSparse] = useState(false);
  const [ttl, setTtl] = useState('');
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const url = selected?.coll ? `${base(instanceId)}/databases/${enc(selected.db)}/collections/${enc(selected.coll)}/indexes` : null;

  const load = useCallback(async () => {
    if (!url) { setIndexes([]); return; }
    try { setIndexes((await apiFetch<{ indexes: IndexInfo[] }>(url)).indexes); setLoadErr(null); } catch { setLoadErr('error'); }
  }, [url]);
  useEffect(() => { void load(); }, [load]);

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!url || !canWrite) return;
    const options: Record<string, unknown> = { ...(unique ? { unique: true } : {}), ...(sparse ? { sparse: true } : {}), ...(ttl.trim() ? { expireAfterSeconds: Number(ttl) } : {}), ...(name.trim() ? { name: name.trim() } : {}) };
    void run(() => post(url, { keys, options })).then((r) => { if (r) void load(); });
  };
  const drop = (n: string) => {
    if (!url || !canWrite) return;
    if (confirm !== n) { setConfirm(n); return; }
    setConfirm(null);
    void run(() => del(`${url}/${enc(n)}`)).then((r) => { if (r) void load(); });
  };
  const fmtKey = (k: IndexInfo['key']) => Object.entries(k).map(([f, d]) => `${f}: ${d}`).join(', ');

  return (
    <div className="flex flex-col gap-3" data-testid="mongo-indexes">
      <CollectionPicker instanceId={instanceId} value={selected} onChange={onSelect} />
      {!selected?.coll ? <p className="text-sm text-hud-muted">{t('indexes.selectColl')}</p> : (
        <>
          <HudPanel>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('indexes.name')}</th><th>{t('indexes.key')}</th><th>{t('indexes.size')}</th><th>{t('indexes.props')}</th><th /></tr></thead>
              <tbody>
                {indexes.map((i) => (
                  <tr key={i.name} className="border-t border-hud-border/50" data-testid="mongo-index-row">
                    <td className="px-3 py-1.5">{i.name}</td><td className="font-mono text-xs">{fmtKey(i.key)}</td><td className="tabular-nums">{fmtBytes(i.sizeB, t)}</td>
                    <td className="text-xs text-hud-muted">{[i.unique && t('indexes.unique'), i.sparse && t('indexes.sparse'), i.ttl !== null && t('indexes.ttl', { sec: i.ttl }), i.partial && t('indexes.partial')].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="pr-3 text-right">
                      {i.name !== '_id_' && <Button type="button" disabled={!canWrite || busy} title={canWrite ? undefined : t('indexes.readOnlyHint')} onClick={() => drop(i.name)} data-testid="mongo-index-drop">{confirm === i.name ? t('indexes.confirmDrop') : t('indexes.drop')}</Button>}
                    </td>
                  </tr>))}
                {indexes.length === 0 && <tr><td colSpan={5} className="px-3 py-2 text-hud-muted">{loadErr ? t('loadError') : t('indexes.none')}</td></tr>}
              </tbody>
            </table>
          </HudPanel>
          <form onSubmit={create} className="flex flex-col gap-2 rounded border border-hud-border p-3" data-testid="mongo-index-form">
            <span className="hud-label">{t('indexes.create')}</span>
            {!canWrite && <p className="text-xs text-hud-warn">{t('indexes.readOnlyHint')}</p>}
            <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('indexes.keys')}</span>
              <input className={`${inputClass} font-mono`} spellCheck={false} value={keys} onChange={(e) => setKeys(e.target.value)} disabled={!canWrite} /></label>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={unique} disabled={!canWrite} onChange={(e) => setUnique(e.target.checked)} />{t('indexes.optUnique')}</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={sparse} disabled={!canWrite} onChange={(e) => setSparse(e.target.checked)} />{t('indexes.optSparse')}</label>
              <label className="flex items-center gap-1"><span className="hud-label">{t('indexes.optTtl')}</span><input className={`${inputClass} w-28`} type="number" min={0} value={ttl} disabled={!canWrite} onChange={(e) => setTtl(e.target.value)} /></label>
              <label className="flex items-center gap-1"><span className="hud-label">{t('indexes.optName')}</span><input className={`${inputClass} w-40`} value={name} disabled={!canWrite} onChange={(e) => setName(e.target.value)} /></label>
            </div>
            <div className="flex items-center gap-3">
              <Button type="submit" variant="primary" disabled={!canWrite || busy} data-testid="mongo-index-create">{t('indexes.createBtn')}</Button>
              {error && <span role="alert" className="text-sm text-hud-danger">{errText(t, error)}</span>}
            </div>
          </form>
        </>)}
    </div>
  );
}
