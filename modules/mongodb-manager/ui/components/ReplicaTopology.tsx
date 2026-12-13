import { useTranslation } from 'react-i18next';
import type { ReplicaSet } from '../useMongo';

const roleText: Record<string, string> = { PRIMARY: 'text-hud-ok', SECONDARY: 'text-hud-primary', ARBITER: 'text-hud-muted' };

export default function ReplicaTopology({ rs }: { rs: ReplicaSet | null }) {
  const { t } = useTranslation('mod:mongodb-manager');
  if (!rs) return <p className="text-sm text-hud-muted" data-testid="mongo-no-rs">{t('overview.noReplica')}</p>;
  return (
    <div data-testid="mongo-topology">
      <p className="mb-2 text-xs text-hud-muted">{t('overview.replicaSet', { name: rs.name ?? '—' })}</p>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-hud-muted"><th className="py-1">{t('overview.member')}</th><th>{t('overview.state')}</th><th>{t('overview.health')}</th><th>{t('overview.lag')}</th></tr></thead>
        <tbody>
          {rs.members.map((m) => (
            <tr key={m.name} className="border-t border-hud-border/50" data-testid="mongo-member">
              <td className="py-1">{m.name}</td>
              <td className={roleText[m.state] ?? 'text-hud-warn'}>{t(`role.${m.state}`, { defaultValue: m.state })}</td>
              <td className={m.up ? 'text-hud-ok' : 'text-hud-danger'}>{m.up ? t('overview.up') : t('overview.down')}</td>
              <td className="tabular-nums">{m.lagSec === null ? '—' : `${m.lagSec} ${t('unit.sec')}`}</td>
            </tr>))}
        </tbody>
      </table>
    </div>
  );
}
