import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IntegrationPicker, inputClass, useAuthRole } from '@ologicos/sdk';
import { FailureView } from './FailureView';
import { B, del, post, put, toFailure, useLoad, type Failure, type Policy, type Step } from './api';

type Draft = Omit<Policy, 'id'> & { id?: string };
const blank = (): Draft => ({
  name: '', enabled: true, priority: 100, lang: 'fr', notifyOnResolve: false, match: { modules: [], instanceIds: [], minSeverity: 'warning' },
  steps: [{ afterMin: 0, channel: 'notification', integrationId: '' }],
});
const offset = (m: number) => (m === 0 ? 'T+0' : m % 60 === 0 ? `T+${m / 60}h` : `T+${m}m`);

/** Éditeur de politiques d'escalade : filtres + paliers T+N liés aux instances du hub d'intégrations. */
export default function PoliciesTab() {
  const { t } = useTranslation('mod:incident-center');
  const isAdmin = useAuthRole(['admin']);
  const { data: list = [], reload } = useLoad<Policy[]>(`${B}/policies`);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const setStep = (i: number, patch: Partial<Step>) => setDraft((d) => d && { ...d, steps: d.steps.map((s, k) => (k === i ? { ...s, ...patch } : s)) });
  const save = async () => {
    if (!draft) return; setFailure(null);
    const { id, ...body } = draft;
    try { if (id) await put(`/policies/${id}`, body); else await post('/policies', body); setDraft(null); await reload(); } catch (e) { setFailure(toFailure(e)); }
  };
  const remove = async (id: string) => { try { await del(`/policies/${id}`); await reload(); } catch (e) { setFailure(toFailure(e)); } };

  return (
    <div className="flex flex-col gap-3 text-sm">
      {failure && <FailureView f={failure} />}
      {!draft && (
        <>
          <div className="flex items-center justify-between">
            <p className="text-hud-muted">{t('policies.hint')}</p>
            {isAdmin && <Button variant="primary" onClick={() => setDraft(blank())}>{t('policies.new')}</Button>}
          </div>
          {list.length === 0 && <p className="text-hud-muted">{t('policies.empty')}</p>}
          <ul className="flex flex-col gap-2">
            {list.map((p) => (
              <li key={p.id} className="rounded border border-hud-border bg-hud-surface p-3" data-testid="policy-row">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{p.name}</span>
                  <span className={p.enabled ? 'text-hud-ok' : 'text-hud-muted'}>{p.enabled ? t('policies.enabled') : t('policies.disabled')}</span>
                  <span className="flex-1 text-hud-muted">{p.steps.map((s) => offset(s.afterMin)).join(' → ')}</span>
                  {isAdmin && <><Button onClick={() => setDraft(p)}>{t('actions.edit')}</Button><Button onClick={() => void remove(p.id)}>{t('actions.delete')}</Button></>}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {draft && (
        <div className="flex flex-col gap-3 rounded border border-hud-accent p-3">
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1">{t('policies.name')}<input className={inputClass} value={draft.name} maxLength={120} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <label className="flex flex-col gap-1">{t('policies.minSeverity')}
              <select className={inputClass} value={draft.match.minSeverity} onChange={(e) => setDraft({ ...draft, match: { ...draft.match, minSeverity: e.target.value as Policy['match']['minSeverity'] } })}>
                {(['info', 'warning', 'critical'] as const).map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1">{t('policies.modules')}
              <input className={inputClass} value={draft.match.modules.join(', ')} placeholder={t('policies.allModules')} onChange={(e) => setDraft({ ...draft, match: { ...draft.match, modules: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) } })} />
            </label>
            <label className="flex flex-col gap-1">{t('policies.lang')}
              <select className={inputClass} value={draft.lang} onChange={(e) => setDraft({ ...draft, lang: e.target.value as 'fr' | 'en' })}><option value="fr">FR</option><option value="en">EN</option></select>
            </label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />{t('policies.enabled')}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.notifyOnResolve} onChange={(e) => setDraft({ ...draft, notifyOnResolve: e.target.checked })} />{t('policies.notifyOnResolve')}</label>
          </div>
          <ol className="flex flex-col gap-2">
            {draft.steps.map((s, i) => (
              <li key={i} className="flex flex-wrap items-end gap-3 rounded border border-hud-border p-2" data-testid="policy-step">
                <label className="flex flex-col gap-1">{t('policies.afterMin')}
                  <input type="number" min={0} max={10080} className={`${inputClass} !w-24`} value={s.afterMin} onChange={(e) => setStep(i, { afterMin: Number(e.target.value) })} />
                </label>
                <label className="flex flex-col gap-1">{t('policies.channel')}
                  <select className={inputClass} value={s.channel} onChange={(e) => setStep(i, { channel: e.target.value as Step['channel'], integrationId: '' })}>
                    <option value="notification">{t('policies.notification')}</option><option value="email">{t('policies.email')}</option>
                  </select>
                </label>
                <IntegrationPicker category={s.channel} value={s.integrationId ? [s.integrationId] : []} label={t('policies.integration')} onChange={(ids) => setStep(i, { integrationId: ids[0] ?? '' })} />
                {s.channel === 'email' && <label className="flex flex-col gap-1">{t('policies.to')}<input className={inputClass} value={s.to ?? ''} maxLength={500} onChange={(e) => setStep(i, { to: e.target.value })} /></label>}
                <label className="flex items-center gap-2"><input type="checkbox" checked={s.onlySeverity === 'critical'} onChange={(e) => setStep(i, { onlySeverity: e.target.checked ? 'critical' : undefined })} />{t('policies.onlyCritical')}</label>
                <Button onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, k) => k !== i) })}>{t('actions.delete')}</Button>
              </li>
            ))}
          </ol>
          <div className="flex gap-2">
            <Button disabled={draft.steps.length >= 6} onClick={() => setDraft({ ...draft, steps: [...draft.steps, { afterMin: 10, channel: 'email', integrationId: '' }] })}>{t('policies.addStep')}</Button>
            <Button variant="primary" disabled={!draft.name.trim() || draft.steps.some((s) => !s.integrationId)} onClick={() => void save()}>{t('common.save')}</Button>
            <Button onClick={() => { setDraft(null); setFailure(null); }}>{t('common.cancel')}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
