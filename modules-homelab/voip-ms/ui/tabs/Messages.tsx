import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useModuleEvents } from '@ologicos/sdk';
import { base, countSegments, errText, fmtDate, fmtPhone, MODULE, post, toNanp, useAction, validNanp, type Sms, type Snapshot, type Thread } from '../useVoipms';

interface SendResult { did: string; delivered: number; segments: number; results: { dst: string; ok: boolean; code?: string; segments: number }[] }

export default function Messages({ instanceId, snapshot, canAct, composeNonce }: { instanceId: string; snapshot: Snapshot; canAct: boolean; composeNonce: number }) {
  const { t, i18n } = useTranslation('mod:voip-ms');
  const [threads, setThreads] = useState<Thread[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [messages, setMessages] = useState<Sms[]>([]);
  const [search, setSearch] = useState('');
  const [composing, setComposing] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const loadThreads = useCallback(async () => {
    try {
      const r = await apiFetch<{ conversations: Thread[] }>(`${base(instanceId)}/conversations${search.trim() ? `?q=${encodeURIComponent(search.trim())}` : ''}`);
      setThreads(r.conversations); setLoadError(false);
    } catch { setLoadError(true); }
  }, [instanceId, search]);
  const loadMessages = useCallback(async () => {
    if (!selected) { setMessages([]); return; }
    try { setMessages((await apiFetch<{ messages: Sms[] }>(`${base(instanceId)}/messages?contact=${encodeURIComponent(selected)}`)).messages); } catch { setLoadError(true); }
  }, [instanceId, selected]);

  useEffect(() => { void loadThreads(); }, [loadThreads]);
  useEffect(() => { void loadMessages(); }, [loadMessages]);
  useEffect(() => { if (composeNonce > 0) { setComposing(true); setSelected(null); } }, [composeNonce]);
  useModuleEvents(MODULE, instanceId, (e) => { if (e.type === 'voip-ms.sms.received' || e.type === 'voip-ms.sms.sent') { void loadThreads(); void loadMessages(); } });

  return (
    <div className="grid h-full min-h-0 grid-cols-[16rem_1fr] gap-3" data-testid="voipms-messages">
      <div className="flex min-h-0 flex-col gap-2 border-r border-hud-border pr-3">
        <div className="flex gap-2">
          <input className={inputClass} type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('messages.search')} aria-label={t('messages.search')} />
          {canAct && <Button variant="primary" onClick={() => { setComposing(true); setSelected(null); }}>{t('messages.new')}</Button>}
        </div>
        {loadError && <p role="alert" className="text-xs text-hud-danger">{t('loadError')}</p>}
        <ul className="min-h-0 flex-1 overflow-auto" aria-label={t('messages.threads')}>
          {threads.length === 0 && <li className="text-sm text-hud-muted">{t('messages.empty')}</li>}
          {threads.map((th) => (
            <li key={th.contact}>
              <button type="button" onClick={() => { setSelected(th.contact); setComposing(false); }} aria-current={selected === th.contact}
                className={`w-full border-b border-hud-border/50 px-2 py-1.5 text-left ${selected === th.contact ? 'bg-hud-surface text-hud-primary' : 'hover:bg-hud-surface/60'}`}>
                <span className="flex justify-between gap-2 text-sm"><span>{fmtPhone(th.contact)}</span><span className="text-xs text-hud-muted">{th.count}</span></span>
                <span className="block truncate text-xs text-hud-muted">{th.last.direction === 'out' ? '→ ' : ''}{th.last.message}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex min-h-0 flex-col gap-2">
        {composing || selected ? (
          <>
            <div className="min-h-0 flex-1 space-y-2 overflow-auto" data-testid="voipms-bubbles" aria-live="polite">
              {selected && messages.map((m) => (
                <div key={m.id} className={`flex ${m.direction === 'out' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[75%] rounded-md border px-3 py-1.5 text-sm ${m.direction === 'out' ? 'border-hud-accent bg-hud-surface text-hud-primary shadow-hud-glow' : 'border-hud-border bg-hud-surface text-hud-text'}`}>
                    <p className="whitespace-pre-wrap break-words">{m.message}</p>
                    {m.media.length > 0 && <p className="text-xs text-hud-muted">{t('messages.mms', { count: m.media.length })}</p>}
                    <p className="mt-0.5 text-right text-xs text-hud-muted">{fmtDate(m.date, i18n.language)}</p>
                  </div>
                </div>
              ))}
              {selected && messages.length === 0 && <p className="text-sm text-hud-muted">{t('messages.empty')}</p>}
            </div>
            {canAct ? <Composer instanceId={instanceId} snapshot={snapshot} contact={selected} onSent={() => { void loadThreads(); void loadMessages(); }} /> : <p className="text-xs text-hud-muted">{t('readOnly')}</p>}
          </>
        ) : <p className="text-sm text-hud-muted">{t('messages.pick')}</p>}
      </div>
    </div>
  );
}

function Composer({ instanceId, snapshot, contact, onSent }: { instanceId: string; snapshot: Snapshot; contact: string | null; onSent: () => void }) {
  const { t } = useTranslation('mod:voip-ms');
  const smsDids = useMemo(() => snapshot.dids.filter((d) => d.smsEnabled), [snapshot.dids]);
  const [did, setDid] = useState('');
  const [bulk, setBulk] = useState(false);
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  const [result, setResult] = useState<SendResult | null>(null);
  const { run, busy, error } = useAction();
  useEffect(() => { setDid((cur) => cur || smsDids[0]?.did || ''); }, [smsDids]);
  useEffect(() => { setResult(null); }, [contact]);

  const dests = useMemo(() => (contact && !bulk ? [contact] : to.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean)), [contact, bulk, to]);
  const unique = useMemo(() => [...new Set(dests.map(toNanp))], [dests]);
  const seg = countSegments(text);
  const invalid = unique.length === 0 || unique.length > 50 || !unique.every(validNanp) || !did || !text.trim() || seg.length > 1600;

  const send = async () => {
    const r = await run(() => post<SendResult>(`${base(instanceId)}/sms/send`, { did, destinations: unique, message: text }));
    if (r) { setResult(r); if (r.results.every((x) => x.ok)) setText(''); onSent(); }
  };

  return (
    <form className="flex flex-col gap-2 border-t border-hud-border pt-2" onSubmit={(e) => { e.preventDefault(); if (!invalid) void send(); }} data-testid="voipms-composer">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2"><span className="hud-label">{t('messages.from')}</span>
          <select className={inputClass} value={did} onChange={(e) => setDid(e.target.value)} aria-label={t('messages.from')}>
            {smsDids.length === 0 && <option value="">{t('messages.noSmsDid')}</option>}
            {smsDids.map((d) => <option key={d.did} value={d.did}>{fmtPhone(d.did)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={bulk} onChange={(e) => setBulk(e.target.checked)} />{t('messages.bulk')}</label>
      </div>
      {(bulk || !contact) && (
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(bulk ? 'messages.recipients' : 'messages.recipient')}</span>
          {bulk ? <textarea className={inputClass} rows={3} value={to} onChange={(e) => setTo(e.target.value)} placeholder={t('messages.recipientsHint')} />
            : <input className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} placeholder="418 555 0199" inputMode="tel" />}
          {to.trim() && !unique.every(validNanp) && <span className="text-xs text-hud-danger">{t('messages.invalidNumber')}</span>}
          {unique.length > 50 && <span className="text-xs text-hud-danger">{t('messages.tooMany')}</span>}
        </label>
      )}
      <textarea className={inputClass} rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('messages.compose')} aria-label={t('messages.compose')} maxLength={1600} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-hud-muted">
        <span data-testid="voipms-counter" className={seg.ucs2 ? 'text-hud-warn' : ''}>{t('messages.counter', { length: seg.length, per: seg.perSegment, segments: seg.segments })}{seg.ucs2 ? ` · ${t('messages.ucs2')}` : ''}</span>
        <Button type="submit" variant="primary" disabled={invalid || busy}>{busy ? t('messages.sending') : t('messages.send', { count: unique.length || 1 })}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {result && (
        <ul role="status" className="text-xs" data-testid="voipms-send-result">
          {result.results.map((r) => <li key={r.dst} className={r.ok ? 'text-hud-ok' : 'text-hud-danger'}>{fmtPhone(r.dst)} — {r.ok ? t('messages.sent') : errText(t, r.code)}</li>)}
        </ul>
      )}
    </form>
  );
}
