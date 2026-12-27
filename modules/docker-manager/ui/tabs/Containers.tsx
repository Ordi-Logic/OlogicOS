import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Meter, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, ctrBase, errText, fmtBytes, matchesFilter, matchesQuery, post, stateTone, useAction, portLink, type Ctr, type Filter, type Snapshot } from '../useDocker';

type View = 'stacks' | 'list';
const FILTERS: Filter[] = ['all', 'active', 'stopped', 'unhealthy'];
type Pending = { kind: 'stack'; project: string; action: 'stop' | 'restart' } | { kind: 'remove'; ctr: Ctr } | null;

function PortBadges({ c, host }: { c: Ctr; host?: string }) {
  const seen = new Set<string>();
  const single = c.ports.filter((p) => p.hostPort && !(seen.has(`${p.hostPort}/${p.proto}`) || (seen.add(`${p.hostPort}/${p.proto}`), false)));
  // Ports consécutifs (hôte et conteneur) regroupés en plage : 50000→50000 … 50100→50100 devient 50000-50100→50000-50100.
  const sorted = [...single].sort((a, b) => a.proto.localeCompare(b.proto) || (a.ip ?? '').localeCompare(b.ip ?? '') || (a.hostPort as number) - (b.hostPort as number));
  const ports: { first: Ctr['ports'][number]; endH: number; endC: number }[] = [];
  for (const p of sorted) {
    const l = ports[ports.length - 1];
    if (l && l.first.proto === p.proto && l.first.ip === p.ip && l.endH + 1 === p.hostPort && l.endC + 1 === p.containerPort) { l.endH = p.hostPort as number; l.endC = p.containerPort; }
    else ports.push({ first: p, endH: p.hostPort as number, endC: p.containerPort });
  }
  return (
    <span className="flex flex-wrap gap-1">
      {ports.map(({ first: p, endH, endC }) => {
        const range = endH !== p.hostPort;
        const label = range ? `${p.hostPort}-${endH}→${p.containerPort}-${endC}/${p.proto}` : `${p.hostPort}→${p.containerPort}/${p.proto}`;
        const href = range ? null : portLink(host, p);
        const cls = 'rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-primary';
        return href ? <a key={label} data-testid="dm-port" className={`${cls} hover:border-hud-accent`} href={href} target="_blank" rel="noopener noreferrer">{label}</a> : <span key={label} data-testid="dm-port" className={cls}>{label}</span>;
      })}
    </span>
  );
}

function Row({ c, host, canAct, busy, onAct, onLogs, onInspect, onEdit, onRemove }: {
  c: Ctr; host?: string; canAct: boolean; busy: boolean; onEdit: (c: Ctr) => void; onAct: (c: Ctr, a: string) => void; onLogs: (c: Ctr, live?: boolean) => void; onInspect: (c: Ctr) => void; onRemove: (c: Ctr) => void;
}) {
  const { t } = useTranslation('mod:docker-manager');
  const running = c.state === 'running' || c.state === 'restarting';
  const b = 'px-2 py-0.5 text-xs';
  return (
    <li className="flex flex-col gap-1.5 rounded border border-hud-border px-3 py-2" data-testid="dm-row" data-name={c.name} data-state={c.state}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="truncate text-sm font-medium text-hud-primary hover:underline" onClick={() => onInspect(c)} title={t('containers.inspect')}>{c.name}</button>
        <span className={`rounded border border-current px-1.5 py-0.5 text-xs ${stateTone(c)}`} data-testid="dm-state">{t(`state.${c.state}`, { defaultValue: c.state })}</span>
        {c.health !== 'none' && <span className={`rounded border border-current px-1.5 py-0.5 text-xs ${c.health === 'unhealthy' ? 'text-hud-danger' : c.health === 'starting' ? 'text-hud-warn' : 'text-hud-ok'}`} data-testid="dm-health">{t(`health.${c.health}`)}</span>}
        {c.restartCount > 0 && <span className="text-xs text-hud-warn" data-testid="dm-restarts">{t('containers.restarts', { count: c.restartCount })}</span>}
        <span className="truncate text-xs text-hud-muted">{c.image}{c.tag ? `:${c.tag}` : ''} · {c.status}</span>
        <span className="ml-auto flex flex-wrap gap-1">
          <Button className={b} data-testid="dm-start" disabled={!canAct || busy || c.state === 'running'} onClick={() => onAct(c, 'start')}>{t('actions.start')}</Button>
          <Button className={b} data-testid="dm-stop" disabled={!canAct || busy || !running} onClick={() => onAct(c, 'stop')}>{t('actions.stop')}</Button>
          <Button className={b} data-testid="dm-restart" disabled={!canAct || busy || !running} onClick={() => onAct(c, 'restart')}>{t('actions.restart')}</Button>
          <Button className={b} disabled={!canAct || busy || !running} onClick={() => onAct(c, c.state === 'paused' ? 'unpause' : 'pause')}>{c.state === 'paused' ? t('actions.unpause') : t('actions.pause')}</Button>
          <Button className={b} data-testid="dm-logs" disabled={!canAct} onClick={() => onLogs(c)}>{t('actions.logs')}</Button>
          {running && <Button className={b} data-testid="dm-open-console" disabled={!canAct} onClick={() => onLogs(c, true)}>{t('actions.console')}</Button>}
          <Button className={b} disabled={!canAct} onClick={() => onInspect(c)}>{t('actions.inspect')}</Button>
          <Button className={b} data-testid="dm-edit" disabled={!canAct || busy} onClick={() => onEdit(c)}>{t('actions.edit')}</Button>
          <Button className={b} variant="danger" data-testid="dm-remove" disabled={!canAct || busy} onClick={() => onRemove(c)}>{t('actions.remove')}</Button>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <PortBadges c={c} host={host} />
        {c.state === 'running' && (
          <div className="grid min-w-[16rem] flex-1 grid-cols-2 gap-3">
            <Meter label={t('meters.cpu')} value={c.cpuPct === null ? null : Math.min(100, c.cpuPct)} display={c.cpuPct === null ? '—' : `${c.cpuPct.toFixed(1)} %`} warn={85} />
            <Meter label={t('meters.ram')} value={c.memPct} display={c.memUsed === null ? '—' : `${fmtBytes(c.memUsed)}${c.memPct === null ? '' : ` (${Math.round(c.memPct)} %)`}`} warn={85} />
          </div>)}
      </div>
    </li>
  );
}

export default function Containers({ instanceId, snapshot, host, canAct, onLogs, onInspect, onEdit, onChanged }: {
  instanceId: string; snapshot: Snapshot; host?: string; canAct: boolean; onEdit: (c: Ctr) => void; onLogs: (c: Ctr, live?: boolean) => void; onInspect: (c: Ctr) => void; onChanged: () => void;
}) {
  const { t } = useTranslation('mod:docker-manager');
  const [view, setView] = useState<View>('stacks');
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState<Pending>(null);
  const [confirmName, setConfirmName] = useState('');
  const [force, setForce] = useState(false);
  const [rmVolumes, setRmVolumes] = useState(false);
  const act = useAction();
  const note = useAction();

  const visible = useMemo(() => snapshot.containers.filter((c) => matchesFilter(c, filter) && matchesQuery(c, q)), [snapshot.containers, filter, q]);
  const groups = useMemo(() => {
    const m = new Map<string, Ctr[]>();
    for (const c of visible) m.set(c.stack, [...(m.get(c.stack) ?? []), c]);
    return [...m.entries()].sort(([a], [b]) => (a === '' ? 1 : 0) - (b === '' ? 1 : 0) || a.localeCompare(b));
  }, [visible]);

  const run = (c: Ctr, a: string) => void act.run(() => post(`${ctrBase(instanceId, c.id)}/${a}`)).then((r) => { if (r) onChanged(); });
  const stackAct = (project: string, a: string) => void note.run(() => post(`${base(instanceId)}/stacks/${encodeURIComponent(project)}/${a}`), { success: true }).then((r) => { if (r) { setPending(null); onChanged(); } });
  const confirmRemove = () => {
    if (pending?.kind !== 'remove') return;
    void act.run(() => post(`${ctrBase(instanceId, pending.ctr.id)}/remove`, { confirm: confirmName, force, removeVolumes: rmVolumes }), { success: true }).then((r) => { if (r) { setPending(null); onChanged(); } });
  };
  const row = (c: Ctr) => <Row key={c.id} c={c} host={host} canAct={canAct} busy={act.busy} onAct={run} onLogs={onLogs} onInspect={onInspect} onEdit={onEdit} onRemove={(x) => { setPending({ kind: 'remove', ctr: x }); setConfirmName(''); setForce(false); setRmVolumes(false); act.clear(); }} />;

  return (
    <div className="flex flex-col gap-3" data-testid="dm-containers">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t('containers.view')} className="flex overflow-hidden rounded-md border border-hud-border">
          {(['stacks', 'list'] as View[]).map((v) => (
            <button key={v} type="button" data-testid={`dm-view-${v}`} aria-pressed={view === v} onClick={() => setView(v)} className={`px-3 py-1 text-sm ${view === v ? 'bg-hud-accent/20 text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`containers.view_${v}`)}</button>))}
        </div>
        <input className={`${inputClass} max-w-xs`} type="search" data-testid="dm-search" aria-label={t('containers.search')} placeholder={t('containers.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div role="group" aria-label={t('containers.filter')} className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button key={f} type="button" data-testid={`dm-filter-${f}`} aria-pressed={filter === f} onClick={() => setFilter(f)}
              className={`rounded border px-2 py-0.5 text-xs ${filter === f ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>{t(`filters.${f}`)}</button>))}
        </div>
        <span className="ml-auto text-xs text-hud-muted" data-testid="dm-visible-count">{t('containers.count', { count: visible.length })}</span>
      </div>
      {(act.error || note.error) && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error ?? note.error)}</p>}
      {snapshot.partial && <p className="text-xs text-hud-warn">{t('containers.partial')}</p>}
      {!visible.length ? <p className="text-sm text-hud-muted" data-testid="dm-empty">{t('containers.empty')}</p> : view === 'list' ? (
        <ul className="flex flex-col gap-2">{visible.map(row)}</ul>
      ) : (
        <div className="flex flex-col gap-2">
          {groups.map(([name, list]) => {
            const isOpen = open[name] ?? true;
            const run_ = list.filter((c) => c.state === 'running').length;
            const bad = list.filter((c) => c.health === 'unhealthy').length;
            return (
              <section key={name || '__none'} className="rounded border border-hud-border" data-testid="dm-stack" data-stack={name}>
                <header className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <button type="button" aria-expanded={isOpen} data-testid="dm-stack-toggle" className="flex items-center gap-2 text-sm font-medium text-hud-primary" onClick={() => setOpen((o) => ({ ...o, [name]: !isOpen }))}>
                    <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span>{name || t('containers.noStack')}
                  </button>
                  <span className="text-xs text-hud-muted">{t('containers.stackCount', { running: run_, total: list.length })}</span>
                  {bad > 0 && <span className="text-xs text-hud-danger">{t('containers.stackUnhealthy', { count: bad })}</span>}
                  {name && (
                    <span className="ml-auto flex gap-1">
                      <Button className="px-2 py-0.5 text-xs" data-testid="dm-stack-start" disabled={!canAct || note.busy} onClick={() => stackAct(name, 'start')}>{t('stack.startAll')}</Button>
                      <Button className="px-2 py-0.5 text-xs" data-testid="dm-stack-stop" disabled={!canAct || note.busy} onClick={() => { note.clear(); setPending({ kind: 'stack', project: name, action: 'stop' }); }}>{t('stack.stopAll')}</Button>
                      <Button className="px-2 py-0.5 text-xs" data-testid="dm-stack-restart" disabled={!canAct || note.busy} onClick={() => { note.clear(); setPending({ kind: 'stack', project: name, action: 'restart' }); }}>{t('stack.restartAll')}</Button>
                    </span>)}
                </header>
                {isOpen && <ul className="flex flex-col gap-2 px-3 pb-3">{list.map(row)}</ul>}
              </section>);
          })}
        </div>)}

      {pending?.kind === 'stack' && (
        <ConfirmDialog title={t(`stack.confirm_${pending.action}`, { name: pending.project })} warning={t('stack.confirmWarning')} confirmLabel={t(`stack.${pending.action}All`)}
          busy={note.busy} error={note.error ? errText(t, note.error) : undefined} onCancel={() => setPending(null)} onConfirm={() => stackAct(pending.project, pending.action)} />)}
      {pending?.kind === 'remove' && (
        <ConfirmDialog title={t('remove.title', { name: pending.ctr.name })} warning={t('remove.warning')} confirmLabel={t('actions.remove')} busy={act.busy} disabled={confirmName !== pending.ctr.name}
          error={act.error ? errText(t, act.error) : undefined} onCancel={() => setPending(null)} onConfirm={confirmRemove}>
          <label className="mb-2 flex flex-col gap-1 text-sm"><span className="hud-label">{t('remove.typeName', { name: pending.ctr.name })}</span>
            <input className={inputClass} data-testid="dm-remove-name" autoComplete="off" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} /></label>
          <label className="mb-1 flex items-center gap-2 text-sm"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />{t('remove.force')}</label>
          <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={rmVolumes} onChange={(e) => setRmVolumes(e.target.checked)} />{t('remove.volumes')}</label>
        </ConfirmDialog>)}
    </div>
  );
}
