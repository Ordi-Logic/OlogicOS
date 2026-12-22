import { useTranslation } from 'react-i18next';
import { fmtBytes, fmtNum, type Snapshot } from '../useImmich';

export default function Overview({ snapshot }: { snapshot: Snapshot }) {
  const { t, i18n } = useTranslation('mod:immich');
  const l = i18n.language;
  const s = snapshot.stats;
  const st = snapshot.storage;
  const cell = (label: string, value: string, id: string) => (
    <div className="rounded border border-hud-border bg-hud-surface p-3"><div className="hud-label">{label}</div><div className="text-lg tabular-nums text-hud-primary" data-testid={id}>{value}</div></div>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {cell(t('overview.photos'), fmtNum(s?.photos, l), 'immich-ov-photos')}
        {cell(t('overview.videos'), fmtNum(s?.videos, l), 'immich-ov-videos')}
        {cell(t('overview.usage'), fmtBytes(s?.usageBytes, l), 'immich-ov-usage')}
        {cell(t('overview.disk'), st ? `${fmtBytes(st.usedBytes, l)} / ${fmtBytes(st.sizeBytes, l)}` : '—', 'immich-ov-disk')}
      </div>
      {snapshot.unavailable.length > 0 && (
        <p role="status" className="text-sm text-hud-warn">{t('overview.unavailable', { sections: snapshot.unavailable.map((u) => t(`sections.${u.section}`, { defaultValue: u.section })).join(', ') })}</p>
      )}
      {s && s.users.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead className="text-hud-muted"><tr><th className="py-1">{t('overview.user')}</th><th>{t('overview.photos')}</th><th>{t('overview.videos')}</th><th>{t('overview.usage')}</th><th>{t('overview.quota')}</th></tr></thead>
          <tbody>
            {s.users.map((u) => (
              <tr key={u.userId ?? u.name} className="border-t border-hud-border tabular-nums">
                <td className="py-1">{u.name ?? '—'}</td><td>{fmtNum(u.photos, l)}</td><td>{fmtNum(u.videos, l)}</td><td>{fmtBytes(u.usageBytes, l)}</td><td>{u.quotaBytes === null ? t('overview.unlimited') : fmtBytes(u.quotaBytes, l)}</td>
              </tr>))}
          </tbody>
        </table>
      )}
    </div>
  );
}
