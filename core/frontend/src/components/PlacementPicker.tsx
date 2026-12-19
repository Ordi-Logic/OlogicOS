import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSatellites } from '../apps/system/satellitesApi';
import type { Instance, Manifest, Placement, PlacementMode } from '../types';

const MASTER = 'master';
const key = (n: string | null) => n ?? MASTER;
const fromKey = (k: string): string | null => (k === MASTER ? null : k);

/** Modes de placement multi-nœuds déclarés par le module (`satellite.placement.modes`) ; absent = pas de cluster pour ce module. */
export const placementModes = (m?: Manifest | null): PlacementMode[] => (m?.satellite?.placement?.modes?.length ? ['single', ...m.satellite.placement.modes] : []);

const current = (i: Instance): Placement => i.placement ?? { mode: 'single', nodes: [i.satelliteId ?? null], failback: false, graceSeconds: 30 };

/**
 * Placement d'une instance sur un ou plusieurs nœuds (maître / satellites) : un nœud, basculement automatique ou réplication.
 * Appliqué par un bouton (plusieurs champs liés) ; l'ordre des nœuds est leur priorité de basculement.
 */
export function PlacementPicker({ manifest, instance, disabled = false, error = null, onApply }: {
  manifest: Manifest | null | undefined; instance: Instance; disabled?: boolean; error?: string | null; onApply: (p: Placement) => void;
}) {
  const { t } = useTranslation();
  const { data } = useSatellites(true);
  const modes = placementModes(manifest);
  const cur = current(instance);
  const sig = JSON.stringify(cur);
  const [mode, setMode] = useState<PlacementMode>(cur.mode);
  const [nodes, setNodes] = useState<string[]>(cur.nodes.map(key));
  const [failback, setFailback] = useState(cur.failback);
  const [grace, setGrace] = useState(cur.graceSeconds);
  const [open, setOpen] = useState(false); // section repliée par défaut
  useEffect(() => { setMode(cur.mode); setNodes(cur.nodes.map(key)); setFailback(cur.failback); setGrace(cur.graceSeconds); }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  const sats = useMemo(() => (data?.items ?? []).filter((s) => s.status !== 'revoked' || nodes.includes(s.id)), [data, nodes]);
  if (modes.length === 0 || !data || (!data.available && nodes.length <= 1 && cur.mode === 'single' && !instance.satelliteId)) return null;

  const nameOf = (k: string) => (k === MASTER ? t('instances.runOn.master') : sats.find((s) => s.id === k)?.name ?? k);
  const stateOf = (k: string) => (k === MASTER ? 'online' : sats.find((s) => s.id === k)?.status ?? 'offline');
  const need = mode === 'single' ? 1 : 2;
  const valid = nodes.length >= need && (mode !== 'single' || nodes.length === 1) && Number.isInteger(grace) && grace >= 5 && grace <= 3600;
  const toggle = (k: string) => {
    if (mode === 'single') { setNodes([k]); return; }
    setNodes((cur2) => (cur2.includes(k) ? cur2.filter((x) => x !== k) : [...cur2, k]));
  };
  const move = (k: string, d: -1 | 1) => setNodes((ns) => { const i = ns.indexOf(k); const j = i + d; if (i < 0 || j < 0 || j >= ns.length) return ns; const c = [...ns]; [c[i], c[j]] = [c[j], c[i]]; return c; });
  const changeMode = (m: PlacementMode) => { setMode(m); if (m === 'single') setNodes((ns) => ns.slice(0, 1)); };
  // Nœuds retenus d'abord, dans leur ordre de priorité ; les autres ensuite.
  const candidates = [MASTER, ...sats.map((s) => s.id)];
  const all = [...nodes.filter((k) => candidates.includes(k)), ...candidates.filter((k) => !nodes.includes(k))];
  const active = instance.satelliteId ?? MASTER;
  const dirty = JSON.stringify({ mode, nodes: nodes.map(fromKey), failback: mode === 'failover' && failback, graceSeconds: grace }) !== JSON.stringify({ mode: cur.mode, nodes: cur.nodes, failback: cur.failback, graceSeconds: cur.graceSeconds });
  const storage = Boolean(manifest?.federation?.files);

  const summaryNodes = cur.nodes.map((n) => nameOf(key(n))).join(', ');
  const summary = `${t(`instances.placement.modes.${cur.mode}`)} · ${summaryNodes}`;

  return (
    <fieldset className="mb-3 flex flex-col gap-2 rounded-md border border-hud-border p-3" disabled={disabled}>
      <legend className="px-1">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="hud-label flex items-center gap-1 hover:text-hud-primary">
          <span aria-hidden>{open ? '▾' : '▸'}</span>{t('instances.placement.label')}
        </button>
      </legend>
      {!open && (
        <button type="button" aria-expanded={false} onClick={() => setOpen(true)} data-testid="placement-summary"
          className="-m-3 flex flex-col gap-0.5 rounded-md p-3 text-left text-sm hover:bg-hud-accent/10">
          <span className="min-w-0 break-words">{summary}</span>
          {cur.mode === 'failover' && <span className="text-xs text-hud-muted">{t('instances.placement.summaryFailover', { active: nameOf(active), grace: cur.graceSeconds })}{cur.failback ? ` · ${t('instances.placement.summaryFailback')}` : ''}</span>}
        </button>
      )}
      {open && <>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-hud-muted">{t('instances.placement.mode')}</span>
        <select value={mode} onChange={(e) => changeMode(e.target.value as PlacementMode)}
          className="w-full rounded-md border border-hud-border bg-hud-surface px-2.5 py-1.5 text-sm outline-none focus:border-hud-accent">
          {modes.map((m) => <option key={m} value={m}>{t(`instances.placement.modes.${m}`)}</option>)}
        </select>
      </label>
      <p className="text-xs text-hud-muted">{t(`instances.placement.modeHint.${mode}`)}</p>
      <span className="text-xs text-hud-muted">{storage ? t('instances.placement.nodesAvailable') : t('instances.placement.nodes')}</span>
      <ul className="flex flex-col gap-1">
        {all.map((k) => {
          const on = nodes.includes(k); const idx = nodes.indexOf(k);
          const st = stateOf(k);
          const ns = instance.placementState?.[k];
          return (
            <li key={k} className="flex items-center gap-2 rounded border border-hud-border/60 px-2 py-1 text-sm">
              <input type={mode === 'single' ? 'radio' : 'checkbox'} name="placement-node" checked={on} onChange={() => toggle(k)} aria-label={nameOf(k)} />
              <span className="min-w-0 flex-1 break-words">{nameOf(k)}</span>
              <span className={`text-[11px] ${st === 'online' ? 'text-hud-ok' : 'text-hud-warn'}`}>{st === 'online' ? t('instances.placement.online') : t('instances.runOn.offline')}</span>
              {on && cur.mode !== 'single' && ns?.status && <span className={`text-[11px] ${ns.status === 'ok' ? 'text-hud-ok' : ns.status === 'degraded' ? 'text-hud-warn' : 'text-hud-danger'}`}>{ns.status}</span>}
              {on && cur.mode === 'failover' && active === k && <span className="rounded border border-hud-accent px-1 text-[11px] text-hud-primary">{t('instances.placement.active')}</span>}
              {on && mode === 'failover' && (
                <span className="flex gap-1">
                  <button type="button" className="px-1 text-hud-muted hover:text-hud-primary disabled:opacity-30" disabled={idx === 0} onClick={() => move(k, -1)} aria-label={t('instances.placement.up', { name: nameOf(k) })}>↑</button>
                  <button type="button" className="px-1 text-hud-muted hover:text-hud-primary disabled:opacity-30" disabled={idx === nodes.length - 1} onClick={() => move(k, 1)} aria-label={t('instances.placement.down', { name: nameOf(k) })}>↓</button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {mode === 'failover' && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={failback} onChange={(e) => setFailback(e.target.checked)} />{t('instances.placement.failback')}</label>
          <label className="flex items-center gap-2">{t('instances.placement.grace')}
            <input type="number" min={5} max={3600} value={grace} onChange={(e) => setGrace(Number(e.target.value))} className="w-20 rounded-md border border-hud-border bg-hud-surface px-2 py-1 text-sm outline-none focus:border-hud-accent" />
          </label>
        </div>
      )}
      {mode !== 'single' && storage && <p className="text-xs text-hud-warn">{t('instances.placement.localDiskWarning')}</p>}
      {mode !== 'single' && nodes.length < 2 && <p className="text-xs text-hud-muted">{t('instances.placement.needTwo')}</p>}
      <div className="flex items-center gap-2">
        <button type="button" disabled={!valid || !dirty || disabled} onClick={() => onApply({ mode, nodes: nodes.map(fromKey), failback: mode === 'failover' && failback, graceSeconds: grace })}
          className="rounded-md border border-hud-accent bg-hud-accent/15 px-3 py-1 text-sm text-hud-primary disabled:opacity-40">{disabled ? t('instances.runOn.saving') : t('instances.placement.apply')}</button>
      </div>
      </>}
      {error && <p role="alert" className="text-xs text-hud-danger">{error}</p>}
    </fieldset>
  );
}
