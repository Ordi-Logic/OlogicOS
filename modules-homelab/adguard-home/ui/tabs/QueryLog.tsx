import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass } from '@ologicos/sdk';
import { base, errText, post, useAction, type EntryState, type LogEntry } from '../useAdguard';
import ConfirmDialog from '../components/ConfirmDialog';

const FILTERS = ['all', 'blocked', 'processed'] as const;
type Filter = (typeof FILTERS)[number];
const BADGE: Record<EntryState, string> = { allowed: 'text-hud-ok', blocked: 'text-hud-danger', rewritten: 'text-hud-primary', cache: 'text-hud-muted' };
const PAGE = 50;
const LIVE_MS = 5000;

export default function QueryLog({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:adguard-home');
  const [status, setStatus] = useState<Filter>('all');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [live, setLive] = useState(false);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [oldest, setOldest] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ domain: string; kind: 'allow' | 'block' } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const alive = useRef(true);

  useEffect(() => { const h = setTimeout(() => setSearch(text.trim()), 400); return () => clearTimeout(h); }, [text]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const url = useCallback((olderThan?: string) => {
    const q = new URLSearchParams({ status, limit: String(PAGE) });
    if (search) q.set('search', search);
    if (olderThan) q.set('olderThan', olderThan);
    return `${base(instanceId)}/querylog?${q.toString()}`;
  }, [instanceId, status, search]);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ entries: LogEntry[]; oldest: string | null }>(url());
      if (!alive.current) return;
      setEntries(r.entries); setOldest(r.oldest); setMore(r.entries.length >= PAGE); setFailed(null);
    } catch (e) { if (alive.current) setFailed(e instanceof Error ? e.message : 'error'); } finally { if (alive.current) setLoaded(true); }
  }, [url]);
  useEffect(() => { setLoaded(false); void load(); }, [load]);
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(() => void load(), LIVE_MS);
    return () => clearInterval(timer);
  }, [live, load]);

  const older = async () => {
    const r = await run(() => apiFetch<{ entries: LogEntry[]; oldest: string | null }>(url(oldest ?? undefined)));
    if (r) { setEntries((cur) => [...cur, ...r.entries]); setOldest(r.oldest); setMore(r.entries.length >= PAGE); }
  };
  const apply = async () => {
    if (!confirm) return;
    const r = await run(() => post<{ rule: string }>(`${base(instanceId)}/rules`, confirm));
    if (r) setNotice(t('querylog.ruleAdded', { rule: r.rule }));
    setConfirm(null);
  };
  const time = (v: string) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? v : d.toLocaleTimeString(i18n.language); };

  return (
    <div className="flex flex-col gap-3" data-testid="adguard-querylog">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t('querylog.filter')} className="flex gap-1">
          {FILTERS.map((f) => <Button key={f} variant={status === f ? 'primary' : 'ghost'} aria-pressed={status === f} onClick={() => setStatus(f)}>{t(`querylog.filters.${f}`)}</Button>)}
        </div>
        <input className={`${inputClass} max-w-xs`} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('querylog.search')} aria-label={t('querylog.search')} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />{t('querylog.live')}</label>
        <Button onClick={() => void load()}>{t('refresh')}</Button>
      </div>
      {(failed || error) && <p role="alert" className="text-sm text-hud-danger">{errText(t, failed ?? error)}</p>}
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {loaded && entries.length === 0 && !failed && <p className="text-sm text-hud-muted">{t('querylog.empty')}</p>}
      {entries.length > 0 && (
        <div className="overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="hud-label"><tr><th className="p-1">{t('querylog.time')}</th><th className="p-1">{t('querylog.domain')}</th><th className="p-1">{t('querylog.client')}</th><th className="p-1">{t('querylog.status')}</th><th className="p-1">{t('querylog.detail')}</th><th className="p-1 text-right">{t('querylog.ms')}</th>{canAct && <th className="p-1" />}</tr></thead>
            <tbody>
              {entries.map((e, i) => (
                <tr key={`${e.time}-${e.domain}-${e.client}-${i}`} className="border-t border-hud-border/50" data-testid="adguard-log-row">
                  <td className="whitespace-nowrap p-1 text-hud-muted">{time(e.time)}</td>
                  <td className="max-w-xs truncate p-1" title={e.domain}>{e.domain} <span className="text-xs text-hud-muted">{e.qtype}</span></td>
                  <td className="p-1">{e.clientName ?? e.client}</td>
                  <td className={`p-1 ${BADGE[e.state]}`} data-testid="adguard-log-state">{t(`querylog.states.${e.state}`)}</td>
                  <td className="max-w-xs truncate p-1 text-xs text-hud-muted" title={e.rule ?? e.upstream ?? ''}>{e.rule ?? e.upstream ?? ''}</td>
                  <td className="p-1 text-right tabular-nums">{e.ms ?? '—'}</td>
                  {canAct && (
                    <td className="whitespace-nowrap p-1 text-right">
                      {e.state === 'blocked' ? <Button onClick={() => setConfirm({ domain: e.domain, kind: 'allow' })}>{t('querylog.allow')}</Button> : <Button onClick={() => setConfirm({ domain: e.domain, kind: 'block' })}>{t('querylog.block')}</Button>}
                    </td>)}
                </tr>))}
            </tbody>
          </table>
        </div>)}
      {more && <div><Button disabled={busy} onClick={() => void older()}>{t('querylog.older')}</Button></div>}
      {confirm && <ConfirmDialog title={t(`querylog.confirm.${confirm.kind}`)} warning={t(`querylog.confirmText.${confirm.kind}`, { domain: confirm.domain })} confirmLabel={t(confirm.kind === 'allow' ? 'querylog.allow' : 'querylog.block')} busy={busy} onConfirm={() => void apply()} onCancel={() => setConfirm(null)} />}
    </div>
  );
}
