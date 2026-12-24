import { Button, useAuthRole, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { MODULE_ID, text, useDeployments } from './api';
import { useT } from './common';
import { statusClass } from './DeploymentsTab';

/** Derniers déploiements et leur état. */
export default function Widget({ compact = false }: WidgetProps) {
  const { t, i18n } = useT();
  const allowed = useAuthRole(['admin', 'operator']);
  const open = useOpenWorkspace();
  const { data, isError } = useDeployments(allowed);
  return (
    <div className={`flex flex-col gap-2 text-hud-text ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      {allowed && (isError ? <p className="text-hud-danger">{t('errors.generic')}</p> : data?.length === 0 ? <p className="text-hud-muted">{t('history.empty')}</p> : (
        <ul className="flex flex-col gap-1">{(data ?? []).slice(0, compact ? 3 : 5).map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-2"><span className="min-w-0 truncate">{text(d.appName, i18n.language) || d.appId} <span className="text-hud-muted">· {d.target}</span></span><span className={`shrink-0 ${statusClass(d.status)}`}>{d.status === 'running' ? `${d.percent} %` : t(`run.${d.status}`)}</span></li>
        ))}</ul>
      ))}
      <Button onClick={() => open(MODULE_ID, { w: 1100, h: 740 })}>{t('widget.open')}</Button>
    </div>
  );
}
