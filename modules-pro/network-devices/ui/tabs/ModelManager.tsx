import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, HudPanel } from '@ologicos/sdk';
import CapabilityBadges from '../components/CapabilityBadges';
import ConfirmDialog from '../components/ConfirmDialog';
import ModelEditor, { emptyModel } from '../components/ModelEditor';
import { API, errText, useModels, type Model } from '../useNetworkDevices';

type Mode = { kind: 'view' | 'edit' | 'new'; model: Model } | null;

/** CRUD des profils matériels : créer, cloner, éditer (les profils fournis sont en lecture seule), supprimer. */
export default function ModelManager({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation('mod:network-devices');
  const { models, error: loadErr, reload } = useModels();
  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ code: string; details?: string[] } | null>(null);
  const [del, setDel] = useState<Model | null>(null);

  const call = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); await reload(); return true; } catch (e) {
      const code = e instanceof ApiError ? e.message : 'error';
      setErr({ code, details: (e as { details?: string[] }).details }); return false;
    } finally { setBusy(false); }
  };
  const save = async (m: Model) => {
    const ok = await call(() => (mode?.kind === 'new'
      ? apiFetch(`${API}/models`, { method: 'POST', json: m })
      : apiFetch(`${API}/models/${m.modelId}`, { method: 'PUT', json: m })));
    if (ok) setMode(null);
  };
  const clone = async (m: Model) => {
    const id = window.prompt(t('models.clonePrompt'), `${m.modelId}-copy`)?.trim();
    if (!id) return;
    const ok = await call(() => apiFetch(`${API}/models/${m.modelId}/clone`, { method: 'POST', json: { modelId: id, modelName: `${m.modelName} (${t('models.copy')})` } }));
    if (ok) setMode(null);
  };

  if (mode) {
    return (
      <HudPanel title={mode.kind === 'new' ? t('models.new') : mode.model.modelName}>
        <ModelEditor key={mode.model.modelId || 'new'} value={mode.model} readOnly={mode.kind === 'view' || mode.model.builtin} busy={busy} error={err ? errText(t, err.code) : ''} details={err?.details} onSave={(m) => void save(m)} onCancel={() => { setMode(null); setErr(null); }} />
      </HudPanel>);
  }
  return (
    <div className="flex flex-col gap-3" data-testid="nd-models">
      <div className="flex items-center justify-between">
        <p className="text-sm text-hud-muted">{t('models.count', { count: models.length })}</p>
        {canEdit && <Button variant="primary" data-testid="nd-model-new" onClick={() => { setErr(null); setMode({ kind: 'new', model: emptyModel() }); }}>{t('models.new')}</Button>}
      </div>
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err.code)}</p>}
      <ul className="flex flex-col gap-2">
        {models.map((m) => (
          <li key={m.modelId} data-testid="nd-model-row" className="hud-glass flex flex-wrap items-center justify-between gap-3 rounded-md border border-hud-border p-3">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-sm font-medium">{m.vendor} {m.modelName} {m.builtin && <span className="ml-1 rounded border border-hud-border px-1 text-xs text-hud-muted">{t('models.builtin')}</span>}</span>
              <span className="text-xs text-hud-muted">{t(`deviceType.${m.deviceType}`)} · {t(`osFamily.${m.osFamily}`)} · {t('models.portsCount', { count: m.layout.groups.reduce((a, g) => a + (g.ports.list?.length ?? Math.max(0, (g.ports.to ?? 0) - (g.ports.from ?? 0) + 1)), 0) })}</span>
              <CapabilityBadges caps={m.capabilities} />
            </div>
            <div className="flex gap-2">
              <Button onClick={() => { setErr(null); setMode({ kind: m.builtin || !canEdit ? 'view' : 'edit', model: m }); }}>{m.builtin || !canEdit ? t('models.view') : t('models.edit')}</Button>
              {canEdit && <Button data-testid="nd-model-clone" onClick={() => void clone(m)}>{t('models.clone')}</Button>}
              {canEdit && !m.builtin && <Button variant="danger" onClick={() => setDel(m)}>{t('models.delete')}</Button>}
            </div>
          </li>))}
      </ul>
      {del && <ConfirmDialog title={t('models.deleteTitle', { name: del.modelName })} confirmLabel={t('models.delete')} busy={busy} error={err ? errText(t, err.code) : ''} onCancel={() => setDel(null)}
        onConfirm={() => void call(() => apiFetch(`${API}/models/${del.modelId}`, { method: 'DELETE' })).then((ok) => { if (ok) setDel(null); })} />}
    </div>
  );
}
