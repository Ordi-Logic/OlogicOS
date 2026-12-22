import { useTranslation } from 'react-i18next';
import { useAction, base, errText, put, useResource, type Plugin } from '../useWordpress';

interface Props { instanceId: string; canAct: boolean; onChanged: () => void }
interface Resp { items: Plugin[]; total: number; active: number }

export default function Plugins({ instanceId, canAct, onChanged }: Props) {
  const { t } = useTranslation('mod:wordpress');
  const { data, error, reload } = useResource<Resp>(`${base(instanceId)}/plugins`);
  const { run, busy, error: actionError } = useAction();
  const toggle = async (p: Plugin) => {
    const next = p.status === 'active' ? 'inactive' : 'active';
    if (await run(() => put(`${base(instanceId)}/plugins/${p.plugin}`, { status: next }))) { reload(); onChanged(); }
  };
  if (data === null) return <p className="text-sm text-hud-muted">{t('loading')}</p>;
  if (data === undefined) return <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-hud-muted">{t('plugins.summary', { active: data.active, total: data.total })}{!canAct && ` · ${t('plugins.readOnly')}`}</p>
      {actionError && <p role="alert" className="text-sm text-hud-danger">{errText(t, actionError)}</p>}
      {data.items.length === 0 ? <p className="text-sm text-hud-muted">{t('plugins.empty')}</p> : (
        <table className="w-full text-left text-sm" data-testid="wp-plugins">
          <thead><tr className="hud-label"><th className="py-1">{t('plugins.name')}</th><th>{t('plugins.version')}</th><th>{t('plugins.status')}</th></tr></thead>
          <tbody>
            {data.items.map((p) => (
              <tr key={p.plugin} className="border-t border-hud-border/50">
                <td className="py-1.5">{p.name}</td>
                <td className="tabular-nums text-hud-muted">{p.version}</td>
                <td>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" role="switch" aria-label={t('plugins.toggle', { name: p.name })} checked={p.status === 'active'} disabled={!canAct || busy} onChange={() => void toggle(p)} />
                    <span className={p.status === 'active' ? 'text-hud-ok' : 'text-hud-muted'}>{t(`plugins.${p.status}`)}</span>
                  </label>
                </td>
              </tr>))}
          </tbody>
        </table>)}
    </div>
  );
}
