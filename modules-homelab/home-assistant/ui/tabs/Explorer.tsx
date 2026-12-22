import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, IconButton, inputClass } from '@ologicos/sdk';
import { base, del, errText, fmtValue, nameOf, post, useEntities, type Category, type Entity, type HA } from '../useHomeAssistant';
import PinDialog from '../components/PinDialog';

const DOMAINS = ['sensor', 'binary_sensor', 'switch', 'climate', 'light', 'cover', 'scene', 'script', 'camera'];
const PAGE = 50;
const SERVICES: Record<string, string[]> = { switch: ['toggle'], light: ['toggle'], input_boolean: ['toggle'], scene: ['turn_on'], script: ['turn_on'], cover: ['open_cover', 'stop_cover', 'close_cover'] };

function Row({ e, pinned, ha, onPin }: { e: Entity; pinned: boolean; ha: HA; onPin: (e: Entity) => void }) {
  const { t, i18n } = useTranslation('mod:home-assistant');
  const [open, setOpen] = useState(false);
  const a = e.attributes;
  return (
    <>
      <tr className="border-t border-hud-border/50" data-testid="ha-row" data-entity={e.entityId}>
        <td className="max-w-48 truncate py-1 pr-2"><button type="button" className="text-left hover:text-hud-primary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{nameOf(e)}</button></td>
        <td className="hidden max-w-48 truncate pr-2 text-xs text-hud-muted md:table-cell">{e.entityId}</td>
        <td className="pr-2 text-xs">{t(`domains.${e.domain}`, { defaultValue: e.domain })}</td>
        <td className="pr-2 tabular-nums" data-testid="ha-row-state">{fmtValue(t, e, i18n.language)}</td>
        <td className="pr-2 text-xs text-hud-muted">{e.area ?? '—'}</td>
        <td className="whitespace-nowrap text-right">
          {(SERVICES[e.domain] ?? []).map((s) => (
            <Button key={s} className="mr-1 px-2 py-0.5 text-xs" disabled={!ha.canAct || ha.busy[e.entityId]} aria-label={`${t(`actions.${s === 'toggle' ? 'toggle' : s === 'turn_on' ? 'run' : s}`)} ${nameOf(e)}`}
              onClick={() => void ha.act(e, s)}>{t(`actions.${s === 'turn_on' ? 'run' : s}`)}</Button>
          ))}
          {ha.canAct && <IconButton icon="pin" label={pinned ? t('pin.remove') : t('pin.add')} aria-pressed={pinned} className={pinned ? '!text-hud-accent' : ''} onClick={() => onPin(e)} />}
        </td>
      </tr>
      {open && (
        <tr className="bg-hud-surface-strong/40" data-testid="ha-attrs"><td colSpan={6} className="px-2 py-1 text-xs text-hud-muted">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3">
            <dt>{t('explorer.unit')}</dt><dd>{a.unit_of_measurement ?? '—'}</dd>
            <dt>{t('explorer.deviceClass')}</dt><dd>{a.device_class ?? '—'}</dd>
            <dt>{t('explorer.lastChanged')}</dt><dd>{e.lastChanged ? new Date(e.lastChanged).toLocaleString(i18n.language) : '—'}</dd>
            <dt>{t('explorer.columns.state')}</dt><dd>{e.state}</dd>
          </dl>
        </td></tr>
      )}
    </>
  );
}

/** Explorateur : tableau filtrable (domaine, pièce, recherche globale), actions et épinglage au widget. */
export default function Explorer({ instanceId, ha, q }: { instanceId: string; ha: HA; q: string }) {
  const { t } = useTranslation('mod:home-assistant');
  const [domain, setDomain] = useState('');
  const [area, setArea] = useState('');
  const [offset, setOffset] = useState(0);
  const [pinning, setPinning] = useState<Entity | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setOffset(0), [domain, area, q]);
  const { page, loadedAt, error } = useEntities(instanceId, { domain, area, q, limit: PAGE, offset }, ha.tick);
  const pinnedIds = new Set((ha.state?.pinned ?? []).map((p) => p.entityId));

  const togglePin = async (e: Entity) => {
    setErr(null);
    if (pinnedIds.has(e.entityId)) {
      try { await del(`${base(instanceId)}/pins/${encodeURIComponent(e.entityId)}`); await ha.reload(); } catch (x) { setErr(x instanceof ApiError ? x.message : 'error'); }
    } else setPinning(e);
  };
  const confirmPin = async (label: string, category: Category) => {
    const e = pinning; setPinning(null);
    if (!e) return;
    try { await post(`${base(instanceId)}/pins`, { entityId: e.entityId, label, category }); await ha.reload(); } catch (x) { setErr(x instanceof ApiError ? x.message : 'error'); }
  };

  const items = page?.items ?? [];
  const total = page?.total ?? 0;
  return (
    <div className="flex flex-col gap-2" data-testid="ha-explorer">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={t('explorer.columns.domain')} className={`${inputClass} w-44`} value={domain} onChange={(e) => setDomain(e.target.value)}>
          <option value="">{t('explorer.allDomains')}</option>
          {DOMAINS.map((d) => <option key={d} value={d}>{t(`domains.${d}`)}</option>)}
        </select>
        <select aria-label={t('explorer.columns.area')} className={`${inputClass} w-44`} value={area} onChange={(e) => setArea(e.target.value)}>
          <option value="">{t('explorer.allAreas')}</option>
          {(ha.state?.areas ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <span className="text-xs text-hud-muted" data-testid="ha-total">{t('explorer.total', { count: total })}</span>
      </div>
      {(err || ha.actionError) && <p role="alert" className="text-sm text-hud-danger">{errText(t, err ?? ha.actionError)}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      <div className="overflow-auto">
        <table className="w-full text-sm">
          <thead className="hud-label text-left"><tr>
            <th>{t('explorer.columns.name')}</th><th className="hidden md:table-cell">{t('explorer.columns.entity')}</th><th>{t('explorer.columns.domain')}</th>
            <th>{t('explorer.columns.state')}</th><th>{t('explorer.columns.area')}</th><th className="text-right">{t('explorer.columns.actions')}</th>
          </tr></thead>
          <tbody>{items.map((e) => <Row key={e.entityId} e={ha.view(e, loadedAt)} pinned={pinnedIds.has(e.entityId)} ha={ha} onPin={(x) => void togglePin(x)} />)}</tbody>
        </table>
        {page && items.length === 0 && <p className="py-3 text-sm text-hud-muted">{t('noResult')}</p>}
      </div>
      {total > PAGE && (
        <div className="flex items-center justify-end gap-2 text-xs text-hud-muted">
          <span>{t('explorer.page', { from: offset + 1, to: Math.min(offset + PAGE, total), total })}</span>
          <Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>{t('explorer.previous')}</Button>
          <Button disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>{t('explorer.next')}</Button>
        </div>
      )}
      {pinning && <PinDialog entity={pinning} onConfirm={(l, c) => void confirmPin(l, c)} onCancel={() => setPinning(null)} />}
    </div>
  );
}
