import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import Bar from '../components/Bar';
import { fmtAge, fmtMb, freshClass, type BackupInfo, type Database, type Snapshot } from '../useSqlServer';

const STATE_TONE: Record<string, string> = { ONLINE: 'text-hud-ok', RESTORING: 'text-hud-warn', RECOVERING: 'text-hud-warn' };

function Badge({ kind, b, limit, applicable, overdue = false }: { kind: 'full' | 'diff' | 'log'; b: BackupInfo | null | undefined; limit: number; applicable: boolean; overdue?: boolean }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  if (!applicable) return <span className="text-hud-muted" data-testid={`mssql-bk-${kind}`}>—</span>;
  // Full : seuil configuré ; Différentielle : même seuil ; Log : 1/24 du seuil (jamais moins d'1 h).
  const lim = kind === 'log' ? Math.max(1, limit / 24) : limit;
  return (
    <span className={`rounded border border-current px-1.5 py-0.5 text-[11px] ${!b && overdue ? 'text-hud-danger' : freshClass(b, lim)}`} data-testid={`mssql-bk-${kind}`} title={b?.at ?? ''}>
      {t(`backup.${kind}`)} {b ? fmtAge(b.ageHours, t) : t('backup.never')}
    </span>
  );
}

function Row({ d, limit }: { d: Database; limit: number }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  return (
    <tr className="border-t border-hud-border/50 align-top" data-testid="mssql-db-row">
      <td className="px-3 py-1.5"><span className="font-medium">{d.name}</span>{d.readOnly && <span className="ml-1 text-xs text-hud-muted">({t('databases.readOnly')})</span>}</td>
      <td className={STATE_TONE[d.state] ?? 'text-hud-danger'}>{d.state}</td>
      <td>{d.recovery}</td>
      <td className="tabular-nums">{d.compat ?? '—'}</td>
      <td className="min-w-32">
        <Bar pct={d.dataUsedPct} label={`${d.name} ${t('databases.data')}`} />
        <span className="text-xs text-hud-muted">{fmtMb(d.dataUsedMb, t)} / {fmtMb(d.dataMb, t)}</span>
      </td>
      <td className="min-w-32">
        <Bar pct={d.logUsedPct} label={`${d.name} ${t('databases.log')}`} />
        <span className="text-xs text-hud-muted">{fmtMb(d.logUsedMb, t)} / {fmtMb(d.logMb, t)}</span>
      </td>
      <td className="pr-3">
        <span className="flex flex-wrap gap-1">
          <Badge kind="full" b={d.backup?.full} limit={limit} applicable={!!d.backup && d.name !== 'tempdb'} overdue={d.fullOverdue} />
          <Badge kind="diff" b={d.backup?.diff} limit={limit} applicable={!!d.backup && d.name !== 'tempdb' && !!d.backup.diff} />
          <Badge kind="log" b={d.backup?.log} limit={limit} applicable={!!d.backup && d.recovery !== 'SIMPLE'} />
        </span>
      </td>
    </tr>
  );
}

export default function Databases({ snapshot }: { snapshot: Snapshot }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const dbs = snapshot.databases;
  const noBackupInfo = snapshot.unavailable.some((u) => u.section === 'backups');
  return (
    <div className="flex flex-col gap-3" data-testid="mssql-databases">
      {noBackupInfo && <p role="alert" className="text-xs text-hud-warn">{t('databases.backupsUnavailable')}</p>}
      <HudPanel>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('databases.name')}</th><th>{t('databases.state')}</th><th>{t('databases.recovery')}</th><th>{t('databases.compat')}</th><th>{t('databases.data')}</th><th>{t('databases.log')}</th><th>{t('databases.backups')}</th></tr></thead>
          <tbody>
            {dbs.map((d) => <Row key={d.id} d={d} limit={snapshot.backupThresholdHours} />)}
            {dbs.length === 0 && <tr><td colSpan={7} className="px-3 py-2 text-hud-muted">{t('databases.none')}</td></tr>}
          </tbody>
        </table>
      </HudPanel>
    </div>
  );
}
