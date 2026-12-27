import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, fmtBytes, post, useAction, type Img, type Snapshot, type Vol } from '../useDocker';

type Sub = 'images' | 'volumes' | 'networks';
const SUBS: Sub[] = ['images', 'volumes', 'networks'];
const badge = 'rounded border border-current px-1.5 py-0.5 text-xs';

export default function Resources({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const [sub, setSub] = useState<Sub>('images');
  const [del, setDel] = useState<Img | null>(null);
  const [force, setForce] = useState(false);
  const [delVol, setDelVol] = useState<Vol | null>(null);
  const [typed, setTyped] = useState('');
  const act = useAction();
  const removeVol = () => {
    if (!delVol) return;
    void act.run(() => post(`${base(instanceId)}/volumes/remove`, { name: delVol.name, confirm: typed }), { success: true }).then((r) => { if (r) { setDelVol(null); onChanged(); } });
  };
  const remove = () => {
    if (!del) return;
    void act.run(() => post(`${base(instanceId)}/images/remove`, { id: del.id, force, confirm: true }), { success: true }).then((r) => { if (r) { setDel(null); onChanged(); } });
  };
  return (
    <div className="flex flex-col gap-3" data-testid="dm-resources">
      <div role="tablist" aria-label={t('tabs.resources')} className="flex gap-1">
        {SUBS.map((k) => (
          <button key={k} role="tab" type="button" aria-selected={sub === k} data-testid={`dm-sub-${k}`} onClick={() => setSub(k)}
            className={`rounded px-3 py-1 text-sm ${sub === k ? 'bg-hud-accent/20 text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`resources.${k}`)} <span className="text-xs tabular-nums">{snapshot[k].length}</span></button>))}
      </div>
      {sub === 'images' && (
        <ul className="flex flex-col gap-1.5">
          {snapshot.images.length === 0 && <li className="text-sm text-hud-muted">{t('resources.none')}</li>}
          {snapshot.images.map((i) => (
            <li key={i.id} data-testid="dm-image" className="flex flex-wrap items-center gap-2 rounded border border-hud-border px-3 py-1.5 text-sm">
              <span className="font-medium text-hud-primary">{i.tags.length ? i.tags.join(', ') : t('resources.noTag')}</span>
              <span className="font-mono text-xs text-hud-muted">{i.shortId}</span>
              <span className="text-xs text-hud-muted">{fmtBytes(i.size)}{i.created ? ` · ${new Date(i.created).toLocaleDateString()}` : ''}</span>
              {i.dangling && <span className={`${badge} text-hud-danger`} data-testid="dm-badge-dangling">{t('resources.dangling')}</span>}
              {i.unused && <span className={`${badge} text-hud-warn`} data-testid="dm-badge-unused">{t('resources.unused')}</span>}
              <Button className="ml-auto px-2 py-0.5 text-xs" variant="danger" data-testid="dm-image-delete" disabled={!canAct} onClick={() => { act.clear(); setForce(false); setDel(i); }}>{t('actions.remove')}</Button>
            </li>))}
        </ul>)}
      {sub === 'volumes' && (
        <ul className="flex flex-col gap-1.5">
          {snapshot.volumes.length === 0 && <li className="text-sm text-hud-muted">{t('resources.none')}</li>}
          {snapshot.volumes.map((v) => (
            <li key={v.name} data-testid="dm-volume" className="flex flex-wrap items-center gap-2 rounded border border-hud-border px-3 py-1.5 text-sm">
              <span className="font-medium text-hud-primary">{v.name}</span><span className="text-xs text-hud-muted">{v.driver}</span>
              <span className="truncate font-mono text-xs text-hud-muted">{v.mountpoint ?? ''}</span>
              {v.unused && <span className={`${badge} text-hud-warn`}>{t('resources.unused')}</span>}
              <Button className="ml-auto px-2 py-0.5 text-xs" variant="danger" data-testid="dm-volume-delete" disabled={!canAct} onClick={() => { act.clear(); setTyped(''); setDelVol(v); }}>{t('actions.remove')}</Button>
            </li>))}
        </ul>)}
      {sub === 'networks' && (
        <ul className="flex flex-col gap-1.5">
          {snapshot.networks.length === 0 && <li className="text-sm text-hud-muted">{t('resources.none')}</li>}
          {snapshot.networks.map((n) => (
            <li key={n.id} data-testid="dm-network" className="flex flex-wrap items-center gap-2 rounded border border-hud-border px-3 py-1.5 text-sm">
              <span className="font-medium text-hud-primary">{n.name}</span>
              <span className={`${badge} text-hud-accent`}>{n.driver}</span><span className="text-xs text-hud-muted">{n.scope}{n.internal ? ` · ${t('resources.internal')}` : ''}</span>
              <span className="ml-auto font-mono text-xs text-hud-muted">{n.subnets.join(', ') || '—'}</span>
            </li>))}
        </ul>)}
      {delVol && (
        <ConfirmDialog title={t('resources.deleteVolume', { name: delVol.name })} warning={t('resources.deleteVolumeWarning')} confirmLabel={t('actions.remove')} busy={act.busy} disabled={typed !== delVol.name}
          error={act.error ? errText(t, act.error) : undefined} onCancel={() => setDelVol(null)} onConfirm={removeVol}>
          <label className="mb-3 flex flex-col gap-1 text-sm">{t('resources.typeVolumeName', { name: delVol.name })}
            <input data-testid="dm-volume-confirm-input" value={typed} onChange={(e) => setTyped(e.target.value)} className="rounded border border-hud-border bg-hud-surface px-2 py-1" autoComplete="off" />
          </label>
        </ConfirmDialog>)}
      {del && (
        <ConfirmDialog title={t('resources.deleteImage', { name: del.tags[0] ?? del.shortId })} warning={t('resources.deleteWarning')} confirmLabel={t('actions.remove')} busy={act.busy}
          error={act.error ? errText(t, act.error) : undefined} onCancel={() => setDel(null)} onConfirm={remove}>
          <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />{t('remove.force')}</label>
        </ConfirmDialog>)}
    </div>
  );
}
