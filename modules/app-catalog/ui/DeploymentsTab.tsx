import { useState } from 'react';
import { Modal } from '@ologicos/sdk';
import { errCode, text, useDeployments, type Deployment } from './api';
import { Alert, useErrText, useT } from './common';
import { Progress } from './Progress';

export const statusClass = (s: Deployment['status']) => (s === 'completed' ? 'text-hud-ok' : s === 'failed' ? 'text-hud-danger' : 'text-hud-primary');

export function DeploymentsTab({ admin }: { admin: boolean }) {
  const { t, i18n } = useT(); const errText = useErrText();
  const { data, isError, error } = useDeployments();
  const [open, setOpen] = useState<Deployment | null>(null);
  const appName = (d: Deployment) => text(d.appName, i18n.language) || d.appId;
  if (isError) return <Alert>{errText(errCode(error))}</Alert>;
  if (!data) return <p className="text-sm text-hud-muted">{t('loading')}</p>;
  if (!data.length) return <p className="text-sm text-hud-muted">{t('history.empty')}</p>;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="hud-label border-b border-hud-border">{['date', 'app', 'name', 'target', 'status', ...(admin ? ['user'] : [])].map((c) => <th key={c} scope="col" className="px-2 py-1.5">{t(`history.${c}`)}</th>)}<th className="px-2 py-1.5"><span className="sr-only">{t('history.details')}</span></th></tr></thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.id} data-testid={`run-${d.id}`} className="border-b border-hud-border/50">
                <td className="whitespace-nowrap px-2 py-1.5 text-xs">{new Date(d.at).toLocaleString(i18n.language)}</td>
                <td className="px-2 py-1.5">{appName(d)}</td><td className="px-2 py-1.5">{d.name}</td>
                <td className="px-2 py-1.5">{d.target} <span className="text-xs text-hud-muted">({t(`kind.${d.kind}`)})</span></td>
                <td className={`px-2 py-1.5 ${statusClass(d.status)}`}>{t(`run.${d.status}`)}{d.status === 'running' ? ` · ${d.percent} %` : ''}{d.code ? <span className="block text-xs">{errText(d.code)}</span> : null}</td>
                {admin && <td className="px-2 py-1.5 text-xs text-hud-muted">{d.userName ?? '—'}</td>}
                <td className="px-2 py-1.5"><button type="button" className="text-hud-primary underline" onClick={() => setOpen(d)}>{t('history.details')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && <Modal wide title={t('progress.titleOf', { app: appName(open) })} onClose={() => setOpen(null)}><Progress id={open.id} onClose={() => setOpen(null)} /></Modal>}
    </>
  );
}
