import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, HudPanel, InstancePicker, Sparkline, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import SupplyBar from './components/SupplyBar';
import StateBadge from './components/StateBadge';
import { API, inkSupplies, useHistory, useJobs, usePrinter, type HistoryDay, type Ink, type Snapshot } from './usePrinters';

type Tab = 'supplies' | 'hardware' | 'queue';
const INK_TEXT: Record<Ink, string> = { black: 'text-hud-ink-black', cyan: 'text-hud-ink-cyan', magenta: 'text-hud-ink-magenta', yellow: 'text-hud-ink-yellow', other: 'text-hud-accent' };
const GROUPS: { id: string; kinds: string[] }[] = [
  { id: 'ink', kinds: ['toner', 'ink'] }, { id: 'drum', kinds: ['drum', 'transfer'] }, { id: 'waste', kinds: ['waste'] }, { id: 'fuser', kinds: ['fuser', 'cleaner'] }, { id: 'other', kinds: ['other'] },
];

function Supplies({ s }: { s: Snapshot }) {
  const { t } = useTranslation('mod:printers');
  if (!s.supplies.length) return <p className="text-sm text-hud-muted">{t('supply.none')}</p>;
  return (
    <div className="grid gap-3 md:grid-cols-2" data-testid="pr-supplies">
      {GROUPS.map((g) => {
        const list = s.supplies.filter((x) => g.kinds.includes(x.kind));
        if (!list.length) return null;
        return (
          <HudPanel key={g.id} title={t(`group.${g.id}`)}>
            <div className="flex flex-col gap-3">{list.map((x) => <SupplyBar key={x.index} supply={x} lowPct={s.lowPct} testId={`pr-supply-${x.index}`} />)}</div>
          </HudPanel>);
      })}
    </div>
  );
}

function Hardware({ s }: { s: Snapshot }) {
  const { t, i18n } = useTranslation('mod:printers');
  const rows: [string, string][] = [
    [t('hw.model'), s.model || '—'], [t('hw.serial'), s.serial ?? '—'], [t('hw.protocol'), s.protocolLabel ?? '—'], [t('hw.pages'), s.pageCount !== null && s.pageCount !== undefined ? s.pageCount.toLocaleString(i18n.language) : '—'],
    [t('hw.location'), s.location || '—'], [t('hw.lastSeen'), new Date(s.ts).toLocaleString(i18n.language)],
  ];
  return (
    <div className="grid gap-3 md:grid-cols-2" data-testid="pr-hardware">
      <HudPanel title={t('hw.lcd')}>
        {s.lcd.length ? <pre className="whitespace-pre-wrap rounded border border-hud-border bg-hud-bg/40 p-2 font-mono text-sm text-hud-primary" data-testid="pr-lcd-full">{s.lcd.join('\n')}</pre> : <p className="text-sm text-hud-muted">{t('hw.noLcd')}</p>}
        <h3 className="hud-label mt-3">{t('hw.errors')}</h3>
        {s.errors.length ? <ul className="mt-1 flex flex-wrap gap-1.5" data-testid="pr-errors">{s.errors.map((e) => <li key={e} className="rounded border border-hud-warn px-2 py-0.5 text-xs text-hud-warn">{t(`error.${e}`, { defaultValue: e })}</li>)}</ul> : <p className="text-sm text-hud-ok">{t('hw.noErrors')}</p>}
      </HudPanel>
      <HudPanel title={t('hw.identity')}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-hud-muted">{k}</dt><dd className="truncate">{v}</dd></div>)}</dl>
        <a className="mt-3 inline-block text-sm text-hud-primary underline" href={s.webUrl} target="_blank" rel="noopener noreferrer" data-testid="pr-weblink">{t('hw.webAdmin', { host: s.host })}</a>
      </HudPanel>
      <HudPanel title={t('hw.trays')} className="md:col-span-2">
        {s.trays.length ? (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="pr-trays">
            {s.trays.map((x) => (
              <li key={x.index} className="min-w-0">
                <div className="flex items-baseline justify-between gap-2 text-xs"><span className="truncate">{x.name}{x.media ? ` · ${x.media}` : ''}</span><span className={x.empty ? 'text-hud-danger' : 'text-hud-text'}>{x.empty ? t('hw.trayEmpty') : x.pct !== null ? `${x.pct} %` : t('supply.ok')}</span></div>
                <div className="mt-1 h-2 overflow-hidden rounded-full border border-hud-border bg-hud-bg/40"><div className={`h-full ${x.empty ? 'bg-hud-danger' : 'bg-hud-accent'}`} style={{ width: `${x.pct ?? (x.empty ? 0 : 100)}%` }} /></div>
              </li>))}
          </ul>) : <p className="text-sm text-hud-muted">{t('hw.noTrays')}</p>}
      </HudPanel>
    </div>
  );
}

const seriesOf = (rows: HistoryDay[], color: Ink) => rows.map((r) => r.supplies.find((x) => (x.kind === 'toner' || x.kind === 'ink') && x.color === color)?.pct ?? null);
function Queue({ instanceId, s, tick }: { instanceId: string; s: Snapshot; tick: number }) {
  const { t, i18n } = useTranslation('mod:printers');
  const [days, setDays] = useState<30 | 90>(30);
  const rows = useHistory(instanceId, days);
  const jobs = useJobs(instanceId, tick);
  const colors = useMemo(() => [...new Set(inkSupplies(s).map((x) => x.color))], [s]);
  const perDay = useMemo(() => rows.map((r, i) => (i > 0 && r.pageCount !== null && rows[i - 1]!.pageCount !== null ? Math.max(0, r.pageCount - rows[i - 1]!.pageCount!) : null)), [rows]);
  return (
    <div className="flex flex-col gap-3" data-testid="pr-queue">
      <HudPanel title={t('queue.trend')} actions={[30, 90].map((d) => <Button key={d} aria-pressed={days === d} className={days === d ? 'border-hud-accent text-hud-primary' : ''} onClick={() => setDays(d as 30 | 90)}>{t('queue.days', { count: d })}</Button>)}>
        {rows.length < 2 ? <p className="text-sm text-hud-muted">{t('queue.noHistory')}</p> : (
          <div className="grid gap-4 md:grid-cols-2">
            {colors.map((c) => <div key={c} className={INK_TEXT[c]}><p className="text-xs text-hud-muted">{t('queue.levelOf', { ink: t(`ink.${c}`) })}</p><Sparkline values={seriesOf(rows, c)} min={0} max={100} label={t('queue.levelOf', { ink: t(`ink.${c}`) })} height={40} /></div>)}
            <div className="text-hud-accent"><p className="text-xs text-hud-muted">{t('queue.pagesPerDay')}</p><Sparkline values={perDay} min={0} label={t('queue.pagesPerDay')} height={40} /></div>
          </div>)}
      </HudPanel>
      <HudPanel title={t('queue.jobs')}>
        {jobs.length === 0 ? <p className="text-sm text-hud-muted">{t('queue.noJobs')}</p> : (
          <table className="w-full text-left text-sm" data-testid="pr-jobs">
            <thead className="text-xs text-hud-muted"><tr><th className="py-1 pr-2">{t('queue.date')}</th><th className="pr-2">{t('queue.name')}</th><th className="pr-2">{t('queue.source')}</th><th className="pr-2">{t('queue.copies')}</th><th className="pr-2">{t('queue.pages')}</th><th>{t('queue.status')}</th></tr></thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id} className="border-t border-hud-border/50" data-testid="pr-job" data-status={j.status}>
                  <td className="py-1 pr-2 tabular-nums">{new Date(j.ts).toLocaleString(i18n.language)}</td><td className="max-w-[16rem] truncate pr-2">{j.name}</td>
                  <td className="pr-2">{t(`source.${j.source}`, { defaultValue: j.source })}{j.actor ? ` · ${j.actor}` : ''}</td><td className="pr-2">{j.copies}{j.duplex ? ' ⇄' : ''}</td><td className="pr-2">{j.pages ?? '—'}</td>
                  <td className={j.status === 'failed' ? 'text-hud-danger' : j.status === 'completed' ? 'text-hud-ok' : 'text-hud-muted'}>{t(`jobStatus.${j.status}`)}{j.ippJobId ? ` · IPP #${j.ippJobId}` : ''}{j.code ? ` (${t(`printError.${j.code}`, { defaultValue: j.code })})` : ''}</td>
                </tr>))}
            </tbody>
          </table>)}
      </HudPanel>
    </div>
  );
}

function Printer({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:printers');
  const { snapshot: s, error, reload } = usePrinter(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('supplies');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [tick, setTick] = useState(0);
  const testPage = async () => {
    setBusy(true); setMsg(null);
    try { await apiFetch(`${API}/${instanceId}/test-page`, { method: 'POST', json: {} }); setMsg({ ok: true, text: t('testPage.sent') }); }
    catch (e) { const code = String((e as ApiError).body?.code ?? ''); setMsg({ ok: false, text: t(`printError.${code}`, { defaultValue: t('testPage.failed') }) }); }
    finally { setBusy(false); setTick((n) => n + 1); }
  };
  if (!s) return <p className="text-sm text-hud-muted" role={error ? 'alert' : undefined}>{error ? t('loadError') : t('loading')}</p>;
  const tabs: Tab[] = ['supplies', 'hardware', 'queue'];
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3" data-testid="pr-header">
        <StateBadge state={s.state} />
        <span className="text-sm" data-testid="pr-model">{s.model || s.host}</span>
        {s.location && <span className="text-xs text-hud-muted">{s.location}</span>}
        <span className="rounded border border-hud-accent px-2 py-0.5 text-xs text-hud-primary" data-testid="pr-protocol">{s.protocolLabel ?? '—'}</span>
        <span className="text-xs text-hud-muted">{t('lastCollect', { time: new Date(s.ts).toLocaleString(i18n.language) })}</span>
        <Button onClick={() => void reload(true)} disabled={!canAct}>{t('refresh')}</Button>
        <Button variant="primary" data-testid="pr-testpage" disabled={!canAct || busy || !s.printEnabled || s.status === 'down'} onClick={() => void testPage()}>{t('testPage.button')}</Button>
        {msg && <span role={msg.ok ? 'status' : 'alert'} className={`text-xs ${msg.ok ? 'text-hud-ok' : 'text-hud-danger'}`} data-testid="pr-msg">{msg.text}</span>}
      </div>
      {s.status === 'down' && <p role="alert" className="text-sm text-hud-danger">{t('widget.unreachable')}{s.error ? ` (${t(`printError.${s.error}`, { defaultValue: s.error })})` : ''}</p>}
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {tabs.map((k) => <button key={k} role="tab" type="button" id={`pr-tab-${k}`} aria-selected={tab === k} aria-controls="pr-panel" className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>)}
      </div>
      <div id="pr-panel" role="tabpanel" aria-labelledby={`pr-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'supplies' ? <Supplies s={s} /> : tab === 'hardware' ? <Hardware s={s} /> : <Queue instanceId={instanceId} s={s} tick={tick} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:printers');
  const { data = [] } = useInstances('printers');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const current = id ?? data[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex flex-wrap items-center gap-3"><h2 className="text-hud-primary">{t('title')}</h2><div className="w-60"><InstancePicker moduleId="printers" value={current} onChange={setId} /></div></div>
      {current ? <Printer key={current} instanceId={current} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
