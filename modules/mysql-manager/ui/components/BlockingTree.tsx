import { useTranslation } from 'react-i18next';
import { fmtMs, fmtSec, type BlockNode } from '../useMysql';

function Node({ n, depth }: { n: BlockNode; depth: number }) {
  const { t } = useTranslation('mod:mysql-manager');
  const head = depth === 0 && n.children.length > 0;
  return (
    <li data-testid={head ? 'my-head-blocker' : 'my-blocked-thread'}>
      <div className={`rounded border px-2 py-1 text-sm ${head ? 'border-hud-danger' : 'border-hud-border'}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="tabular-nums">{t('processes.thread')} {n.id}</span>
          {head && <span className="rounded border border-hud-danger px-1 text-[10px] text-hud-danger">{t('processes.headBlocker')}</span>}
          {n.cycle && <span className="rounded border border-hud-warn px-1 text-[10px] text-hud-warn">{t('processes.deadlock')}</span>}
          <span className="text-hud-muted">{n.user ?? '—'}{n.host ? `@${n.host}` : ''}</span>
          {n.db && <span className="text-hud-muted">{n.db}</span>}
          {n.state && <span className="text-hud-muted">{n.state}</span>}
          {!head && n.waitMs > 0 && <span className="text-hud-warn">{t('processes.waiting', { time: fmtMs(n.waitMs, t) })}</span>}
          {n.xactSec !== null && <span className="text-hud-muted">{t('processes.xact', { time: fmtSec(n.xactSec, t) })}</span>}
          {head && n.blockedCount > 0 && <span className="text-hud-muted">{t('processes.blockedCount', { count: n.blockedCount })}</span>}
          {n.blockedByAll.length > 1 && <span className="text-hud-muted">{t('processes.alsoBlockedBy', { ids: n.blockedByAll.slice(1).join(', ') })}</span>}
        </div>
        {n.sql && <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all text-xs text-hud-muted">{n.sql}</pre>}
      </div>
      {n.children.length > 0 && <ul className="ml-4 mt-1 flex flex-col gap-1 border-l border-hud-border pl-3">{n.children.map((c) => <Node key={c.id} n={c} depth={depth + 1} />)}</ul>}
    </li>
  );
}

/** Arbre bloqueur → bloqués ; `orphans` : transactions en attente dont le bloqueur est inconnu (vue de verrous inaccessible). */
export default function BlockingTree({ heads, orphans = [] }: { heads: BlockNode[]; orphans?: BlockNode[] }) {
  const { t } = useTranslation('mod:mysql-manager');
  if (!heads.length && !orphans.length) return <p className="text-sm text-hud-ok" data-testid="my-no-blocking">{t('processes.noBlocking')}</p>;
  return (
    <ul className="flex flex-col gap-2" data-testid="my-blocking-tree">
      {heads.map((h) => <Node key={h.id} n={h} depth={0} />)}
      {orphans.map((o) => <Node key={o.id} n={o} depth={1} />)}
    </ul>
  );
}
