import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { errText, post, useAction } from '../useDocker';
import { TypeConfirm, badge, row } from './common';
import { sbase, useSwarmList, type SwarmNet, type SwarmRes } from './useSwarm';

type Sub = 'secrets' | 'configs' | 'networks';
const SUBS: Sub[] = ['secrets', 'configs', 'networks'];
type Row = { id: string; name: string };

export default function Resources({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t } = useTranslation('mod:docker-manager');
  const [sub, setSub] = useState<Sub>('secrets');
  const list = useSwarmList<SwarmRes | SwarmNet>(instanceId, sub, sub);
  const act = useAction();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [attachable, setAttachable] = useState(false);
  const [del, setDel] = useState<Row | null>(null);
  const isNet = sub === 'networks';
  const open = () => { act.clear(); setName(''); setValue(''); setAttachable(false); setCreating(true); };
  const create = () => void act.run(() => post(`${sbase(instanceId)}/${sub}`, isNet ? { name: name.trim(), attachable } : { name: name.trim(), value }), { success: true }).then((r) => { if (r) { setCreating(false); setValue(''); void list.reload(); } });
  return (
    <div className="flex flex-col gap-3" data-testid="sw-resources">
      <div className="flex items-center gap-1" role="tablist" aria-label={t('swarm.tabs.resources')}>
        {SUBS.map((k) => <button key={k} role="tab" type="button" aria-selected={sub === k} data-testid={`sw-sub-${k}`} onClick={() => setSub(k)} className={`rounded px-3 py-1 text-sm ${sub === k ? 'bg-hud-accent/20 text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`swarm.res.${k}`)}</button>)}
        <Button className="ml-auto" data-testid="sw-res-new" disabled={!canAct} onClick={open}>{t(`swarm.res.new.${sub}`)}</Button>
      </div>
      {!isNet && <p className="text-xs text-hud-muted">{t('swarm.res.valueNote')}</p>}
      {list.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, list.error)}</p>}
      {!list.loading && !list.error && list.items.length === 0 && <p className="text-sm text-hud-muted">{t('swarm.none')}</p>}
      {list.items.map((r) => (
        <div key={r.id} data-testid="sw-res" className={row}>
          <span className="font-medium text-hud-primary">{r.name}</span>
          {isNet && <>
            <span className={`${badge} text-hud-accent`}>{(r as SwarmNet).driver}</span>
            {(r as SwarmNet).attachable && <span className={`${badge} text-hud-muted`}>{t('swarm.res.attachable')}</span>}
            {(r as SwarmNet).ingress && <span className={`${badge} text-hud-muted`}>{t('swarm.res.ingress')}</span>}
            <span className="font-mono text-xs text-hud-muted">{(r as SwarmNet).subnets.join(', ')}</span></>}
          {!isNet && (r as SwarmRes).createdAt && <span className="text-xs text-hud-muted">{new Date((r as SwarmRes).createdAt as string).toLocaleDateString()}</span>}
          {!(isNet && (r as SwarmNet).ingress) && <Button className="ml-auto px-2 py-0.5 text-xs" variant="danger" data-testid="sw-res-remove" disabled={!canAct} onClick={() => { act.clear(); setDel({ id: r.id, name: r.name }); }}>{t('actions.remove')}</Button>}
        </div>))}
      {creating && (
        <ConfirmDialog title={t(`swarm.res.new.${sub}`)} confirmLabel={t('swarm.res.create')} busy={act.busy} disabled={!name.trim() || (!isNet && !value)} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setCreating(false)} onConfirm={create}>
          <label className="mb-3 flex flex-col gap-1 text-sm">{t('swarm.service.name')}<input data-testid="sw-res-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} autoComplete="off" /></label>
          {isNet ? <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={attachable} onChange={(e) => setAttachable(e.target.checked)} />{t('swarm.res.attachable')}</label>
            : <label className="mb-3 flex flex-col gap-1 text-sm">{t('swarm.res.value')}<textarea data-testid="sw-res-value" rows={3} value={value} onChange={(e) => setValue(e.target.value)} className={`${inputClass} font-mono`} autoComplete="off" spellCheck={false} /></label>}
        </ConfirmDialog>)}
      {del && (
        <TypeConfirm title={t('swarm.res.removeTitle', { name: del.name })} warning={t('swarm.res.removeWarning')} expected={del.name} confirmLabel={t('actions.remove')} busy={act.busy} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setDel(null)}
          onConfirm={(c) => void act.run(() => post(`${sbase(instanceId)}/${sub}/${encodeURIComponent(del.id)}/remove`, { confirm: c }), { success: true }).then((r) => { if (r) { setDel(null); void list.reload(); } })} />)}
    </div>
  );
}
