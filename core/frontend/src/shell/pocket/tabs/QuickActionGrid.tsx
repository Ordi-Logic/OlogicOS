import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../../components/Icon';
import { Button, Modal } from '../../../components/ui';
import { ApiError } from '../../../auth/session';
import { useModules } from '../../../sdk/data';
import { tm } from '../../../i18n';
import { useAuthRoleLocal } from '../roles';
import { pocketActions, type PocketAction } from '../model';
import { usePins } from '../pins';
import { useRunAction } from '../usePocketData';

function ManageDialog({ actions, onClose }: { actions: PocketAction[]; onClose: () => void }) {
  const { t } = useTranslation();
  const pins = usePins((s) => s.pins);
  const toggle = usePins((s) => s.toggle);
  const all = actions.map((a) => a.key);
  const on = pins ?? all;
  return (
    <Modal title={t('pocket.actions.manage')} onClose={onClose}>
      <p className="mb-2 text-xs text-hud-muted">{t('pocket.actions.manageHint')}</p>
      <ul className="flex flex-col gap-1">
        {actions.map((a) => (
          <li key={a.key}>
            <label className="flex min-h-11 items-center gap-3 rounded-md px-2 hover:bg-hud-accent/10">
              <input type="checkbox" className="h-5 w-5 accent-[var(--hud-accent)]" checked={on.includes(a.key)} onChange={() => toggle(a.key, all)} />
              <span className="text-sm">{tm(a.moduleId, a.label, a.id)}</span>
            </label>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** Gros boutons tactiles pour les opérations urgentes. L'outil est résolu côté serveur depuis le manifeste ; confirmation si `confirm`. */
export function QuickActionGrid() {
  const { t } = useTranslation();
  const { data: modules = [] } = useModules();
  const canRun = useAuthRoleLocal(['admin', 'operator']);
  const pins = usePins((s) => s.pins);
  const run = useRunAction();
  const [pending, setPending] = useState<PocketAction | null>(null);
  const [manage, setManage] = useState(false);
  const [result, setResult] = useState<{ key: string; ok: boolean } | null>(null);

  const actions = pocketActions(modules.filter((m) => !m.hidden));
  if (actions.length === 0) return null;
  const shown = actions.filter((a) => (pins ?? actions.map((x) => x.key)).includes(a.key));

  const exec = (a: PocketAction, confirmed = false) => {
    setPending(null);
    setResult(null);
    run.mutate({ moduleId: a.moduleId, actionId: a.id, confirmed }, {
      onSuccess: () => setResult({ key: a.key, ok: true }),
      // Outil destructif non déclaré « confirm » : le serveur exige quand même une confirmation.
      onError: (e) => (e instanceof ApiError && e.status === 409 ? setPending(a) : setResult({ key: a.key, ok: false })),
    });
  };
  const click = (a: PocketAction) => (a.confirm ? setPending(a) : exec(a));

  return (
    <section aria-label={t('pocket.actions.title')} data-testid="pocket-actions">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="hud-label">{t('pocket.actions.title')}</h2>
        <button className="min-h-11 px-2 text-xs text-hud-primary" onClick={() => setManage(true)}>{t('pocket.actions.manage')}</button>
      </div>
      {shown.length === 0 ? <p className="text-sm text-hud-muted">{t('pocket.actions.empty')}</p> : (
        <ul className="grid grid-cols-2 gap-2">
          {shown.map((a) => {
            const name = tm(a.moduleId, a.label, a.id);
            const busy = run.isPending && run.variables?.actionId === a.id && run.variables.moduleId === a.moduleId;
            const res = result?.key === a.key ? result : null;
            return (
              <li key={a.key}>
                <button disabled={!canRun || run.isPending} data-testid={`pocket-action-${a.key}`} onClick={() => click(a)}
                  className={`hud-glass flex min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-lg border px-2 py-3 text-center text-sm font-medium transition active:scale-[0.98] disabled:opacity-50 ${res ? (res.ok ? 'border-hud-ok text-hud-ok' : 'border-hud-danger text-hud-danger') : 'border-hud-border text-hud-text'}`}>
                  <Icon name={res ? (res.ok ? 'check' : 'alert') : a.icon ?? 'play'} size={24} className="text-hud-primary" />
                  <span className="break-words">{name}</span>
                  <span className="text-xs text-hud-muted" aria-live="polite">{busy ? t('pocket.actions.running') : res ? t(res.ok ? 'pocket.actions.done' : 'pocket.actions.error') : ' '}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {pending && (
        <Modal title={t('pocket.actions.confirmTitle')} onClose={() => setPending(null)}>
          <p className="mb-4 text-sm">{t('pocket.actions.confirmBody', { name: tm(pending.moduleId, pending.label, pending.id) })}</p>
          <div className="flex justify-end gap-2">
            <Button className="min-h-11" onClick={() => setPending(null)}>{t('pocket.actions.cancel')}</Button>
            <Button variant="danger" className="min-h-11" data-testid="pocket-action-confirm" onClick={() => exec(pending, true)}>{t('pocket.actions.confirm')}</Button>
          </div>
        </Modal>
      )}
      {manage && <ManageDialog actions={actions} onClose={() => setManage(false)} />}
    </section>
  );
}
