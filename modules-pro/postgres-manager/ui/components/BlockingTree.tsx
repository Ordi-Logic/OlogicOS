import { useTranslation } from 'react-i18next';
import { fmtMs, type BlockNode } from '../usePostgres';

function Node({ n, depth }: { n: BlockNode; depth: number }) {
  const { t } = useTranslation('mod:postgres-manager');
  const head = depth === 0;
  return (
    <li data-testid={head ? 'pg-head-blocker' : 'pg-blocked-session'}>
      <div className={`rounded border px-2 py-1 text-sm ${head ? 'border-hud-danger' : 'border-hud-border'}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="tabular-nums">PID {n.pid}</span>
          {head && <span className="rounded border border-hud-danger px-1 text-[10px] text-hud-danger">{t('activity.headBlocker')}</span>}
          {n.cycle && <span className="rounded border border-hud-warn px-1 text-[10px] text-hud-warn">{t('activity.deadlock')}</span>}
          <span className="text-hud-muted">{n.user ?? '—'}{n.host ? `@${n.host}` : ''}</span>
          {n.db && <span className="text-hud-muted">{n.db}</span>}
          {n.state && <span className="text-hud-muted">{n.state}</span>}
          {!head && n.lockWanted && <span className="text-hud-warn">{n.lockWanted} · {fmtMs(n.waitMs, t)}</span>}
          {head && n.blockedCount > 0 && <span className="text-hud-muted">{t('activity.blockedCount', { count: n.blockedCount })}</span>}
          {n.blockedByAll.length > 1 && <span className="text-hud-muted">{t('activity.alsoBlockedBy', { pids: n.blockedByAll.slice(1).join(', ') })}</span>}
        </div>
        {n.sql && <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all text-xs text-hud-muted">{n.sql}</pre>}
      </div>
      {n.children.length > 0 && <ul className="ml-4 mt-1 flex flex-col gap-1 border-l border-hud-border pl-3">{n.children.map((c) => <Node key={c.pid} n={c} depth={depth + 1} />)}</ul>}
    </li>
  );
}

export default function BlockingTree({ heads }: { heads: BlockNode[] }) {
  const { t } = useTranslation('mod:postgres-manager');
  if (!heads.length) return <p className="text-sm text-hud-ok" data-testid="pg-no-blocking">{t('activity.noBlocking')}</p>;
  return <ul className="flex flex-col gap-2" data-testid="pg-blocking-tree">{heads.map((h) => <Node key={h.pid} n={h} depth={0} />)}</ul>;
}
