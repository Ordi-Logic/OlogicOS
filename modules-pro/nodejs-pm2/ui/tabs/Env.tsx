import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useAuthRole } from '@ologicos/sdk';
import { appBase, base, errCode, errText, MASK } from '../api';

interface Entry { key: string; value: string }

export default function Env({ instanceId, app, canAct }: { instanceId: string; app: string; canAct: boolean }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const isAdmin = useAuthRole(['admin']);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [raw, setRaw] = useState('');
  const [mode, setMode] = useState<'table' | 'text'>('table');
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const url = `${appBase(instanceId, app)}/env`;

  const load = useCallback(async () => {
    try { const r = await apiFetch<{ entries: Entry[]; raw?: string }>(url); setEntries(r.entries); setRaw(r.raw ?? ''); setErr(null); }
    catch (e) { setErr(errCode(e)); }
  }, [url]);
  useEffect(() => { void load(); }, [load]);

  const call = async (fn: () => Promise<void>) => { setErr(null); setSaved(false); try { await fn(); } catch (e) { setErr(errCode(e)); } };
  const edit = (i: number, patch: Partial<Entry>) => { setSaved(false); setEntries((l) => l!.map((e, j) => (j === i ? { ...e, ...patch } : e))); };
  const reveal = (i: number, key: string) => call(async () => edit(i, { value: (await apiFetch<{ value: string }>(`${url}/reveal`, { method: 'POST', json: { key } })).value }));
  const revealAll = () => call(async () => setRaw((await apiFetch<{ raw: string }>(`${url}/reveal`, { method: 'POST', json: {} })).raw));
  const save = () => call(async () => {
    await apiFetch(url, { method: 'PUT', json: mode === 'text' ? { raw } : { entries: entries!.filter((e) => e.key) } });
    await load(); setSaved(true);
  });
  const restart = () => call(async () => { await apiFetch(`${base(instanceId)}/processes/control`, { method: 'POST', json: { name: app, action: 'restart' } }); setSaved(false); });

  if (!entries) return <p className="text-sm text-hud-muted">{err ? errText(t, err) : t('loading')}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        {(['table', 'text'] as const).map((m) => <Button key={m} variant={mode === m ? 'primary' : 'ghost'} className="px-2 py-0.5 text-xs" disabled={m === 'text' && !canAct} onClick={() => { setMode(m); void load(); }}>{t(`env.${m}`)}</Button>)}
        {mode === 'text' && isAdmin && <Button className="px-2 py-0.5 text-xs" onClick={() => void revealAll()}>{t('env.revealAll')}</Button>}
      </div>
      <p className="text-xs text-hud-muted">{t('env.hint', { mask: MASK })}</p>
      {mode === 'table' ? (
        <div className="flex flex-col gap-1">
          {entries.map((e, i) => (
            <div key={i} className="flex items-center gap-2">
              <input className={`${inputClass} max-w-xs font-mono`} aria-label={t('env.key')} value={e.key} disabled={!canAct} onChange={(ev) => edit(i, { key: ev.target.value })} />
              <input className={`${inputClass} font-mono`} aria-label={t('env.value')} value={e.value} disabled={!canAct} onFocus={(ev) => ev.target.value === MASK && ev.target.select()} onChange={(ev) => edit(i, { value: ev.target.value })} />
              {canAct && <><Button className="px-2 py-0.5 text-xs" disabled={e.value !== MASK} onClick={() => void reveal(i, e.key)}>{t('env.reveal')}</Button>
                <Button className="px-2 py-0.5 text-xs" onClick={() => setEntries((l) => l!.filter((_, j) => j !== i))}>{t('env.remove')}</Button></>}
            </div>))}
          {!entries.length && <p className="text-sm text-hud-muted">{t('env.empty')}</p>}
          {canAct && <Button className="self-start px-2 py-0.5 text-xs" onClick={() => setEntries([...entries, { key: '', value: '' }])}>{t('env.add')}</Button>}
        </div>
      ) : <textarea className={`${inputClass} min-h-64 font-mono text-xs`} aria-label={t('env.text')} spellCheck={false} value={raw} onChange={(e) => { setRaw(e.target.value); setSaved(false); }} />}
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      {canAct && <div className="flex items-center gap-2"><Button variant="primary" data-testid="pm-env-save" onClick={() => void save()}>{t('save')}</Button>
        {saved && <><span role="status" className="text-sm text-hud-ok">{t('env.saved')}</span><Button onClick={() => void restart()}>{t('actions.restart')}</Button></>}</div>}
    </div>
  );
}
