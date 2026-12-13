import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { connClass, fmtValue, nameOf, stateLabel, unavailable, type Entity } from '../useHomeAssistant';

interface Props {
  entity: Entity;
  /** Étiquette d'épingle (prioritaire sur le nom HA). */
  label?: string;
  canAct: boolean;
  busy?: boolean;
  compact?: boolean;
  onAct: (entity: Entity, service: string, data?: Record<string, unknown>) => void | Promise<unknown>;
}

const SWITCHES = new Set(['switch', 'light', 'input_boolean']);
const pctOf = (b: unknown) => (typeof b === 'number' ? Math.round((b / 255) * 100) : 0);

function Climate({ entity, canAct, onAct }: Pick<Props, 'entity' | 'canAct' | 'onAct'>) {
  const { t, i18n } = useTranslation('mod:home-assistant');
  const a = entity.attributes;
  const step = a.target_temp_step ?? 0.5;
  const target = typeof a.temperature === 'number' ? a.temperature : null;
  const clamp = (v: number) => Math.min(a.max_temp ?? 35, Math.max(a.min_temp ?? 7, v));
  const set = (v: number) => onAct(entity, 'set_temperature', { temperature: clamp(Math.round(v * 10) / 10) });
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-hud-muted">{t('hvac.current')} {typeof a.current_temperature === 'number' ? a.current_temperature.toLocaleString(i18n.language) : '—'}</span>
        <span className="flex items-center gap-1">
          <button type="button" aria-label={`${t('hvac.target')} −`} disabled={!canAct || target === null} className="h-6 w-6 rounded border border-hud-border" onClick={() => target !== null && void set(target - step)}>−</button>
          <span className="min-w-10 text-center tabular-nums text-hud-primary" data-testid="ha-target">{target === null ? '—' : target.toLocaleString(i18n.language)}</span>
          <button type="button" aria-label={`${t('hvac.target')} +`} disabled={!canAct || target === null} className="h-6 w-6 rounded border border-hud-border" onClick={() => target !== null && void set(target + step)}>+</button>
        </span>
      </div>
      {!!a.hvac_modes?.length && (
        <select aria-label={t('actions.setMode')} disabled={!canAct} value={entity.state} className="rounded border border-hud-border bg-hud-surface px-1 py-0.5 text-xs text-hud-text"
          onChange={(e) => void onAct(entity, 'set_hvac_mode', { hvac_mode: e.target.value })}>
          {a.hvac_modes.map((m) => <option key={m} value={m}>{t(`hvac.${m}`, { defaultValue: m })}</option>)}
        </select>
      )}
    </div>
  );
}

function Light({ entity, canAct, onAct }: Pick<Props, 'entity' | 'canAct' | 'onAct'>) {
  const { t } = useTranslation('mod:home-assistant');
  const [v, setV] = useState<number | null>(null);
  const shown = v ?? pctOf(entity.attributes.brightness);
  const commit = () => { if (v !== null) { void onAct(entity, 'turn_on', { brightness_pct: v }); setV(null); } };
  return (
    <input type="range" min={1} max={100} value={shown} disabled={!canAct || entity.state !== 'on'} aria-label={t('actions.brightness')} className="w-full accent-hud-accent"
      onChange={(e) => setV(Number(e.target.value))} onMouseUp={commit} onTouchEnd={commit} onKeyUp={commit} onBlur={commit} />
  );
}

/** Tuile d'une entité : valeur + commande adaptée au domaine (aucun texte ni couleur en dur). */
export default function EntityTile({ entity, label, canAct, busy = false, compact = false, onAct }: Props) {
  const { t, i18n } = useTranslation('mod:home-assistant');
  const name = nameOf(entity, label);
  // Une scène reste « unknown » tant qu'elle n'a pas été lancée : elle n'est pas pour autant indisponible.
  const off = entity.domain === 'scene' ? entity.state === 'unavailable' : unavailable(entity);
  const disabled = !canAct || busy || off;
  const on = entity.state === 'on';
  const cls = off ? 'text-hud-muted' : entity.domain === 'binary_sensor' && on ? 'text-hud-warn' : 'text-hud-primary';

  return (
    <div className={`flex min-w-0 flex-col gap-1 rounded-md border border-hud-border bg-hud-surface ${compact ? 'p-1.5' : 'p-2'}`} data-testid="ha-tile" data-entity={entity.entityId}>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-hud-muted" title={entity.entityId}>{name}</span>
        {SWITCHES.has(entity.domain) ? (
          <button type="button" role="switch" aria-checked={on} aria-label={name} disabled={disabled} onClick={() => void onAct(entity, 'toggle')}
            className={`relative h-5 w-9 shrink-0 rounded-full border transition disabled:opacity-50 ${on ? 'border-hud-accent bg-hud-accent' : 'border-hud-border bg-hud-surface-strong'}`}>
            <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-hud-text transition-all ${on ? 'left-4' : 'left-0.5'}`} />
          </button>
        ) : (entity.domain === 'scene' || entity.domain === 'script') ? (
          <Button className="px-2 py-0.5 text-xs" disabled={disabled} aria-label={`${t('actions.run')} ${name}`} onClick={() => void onAct(entity, 'turn_on')}>{t('actions.run')}</Button>
        ) : null}
      </div>
      {!SWITCHES.has(entity.domain) && entity.domain !== 'scene' && entity.domain !== 'script' && entity.domain !== 'climate' && (
        <span className={`truncate text-sm font-medium tabular-nums ${cls}`} data-testid="ha-value">{fmtValue(t, entity, i18n.language)}</span>
      )}
      {SWITCHES.has(entity.domain) && <span className={`text-xs ${on ? 'text-hud-ok' : 'text-hud-muted'}`}>{stateLabel(t, entity)}</span>}
      {entity.domain === 'light' && !compact && <Light entity={entity} canAct={canAct && !busy} onAct={onAct} />}
      {entity.domain === 'climate' && <Climate entity={entity} canAct={canAct && !busy} onAct={onAct} />}
      {entity.domain === 'cover' && (
        <div className="flex gap-1">
          {(['open_cover', 'stop_cover', 'close_cover'] as const).map((s) => (
            <button key={s} type="button" disabled={disabled} className="flex-1 rounded border border-hud-border px-1 py-0.5 text-xs hover:bg-hud-accent/15 disabled:opacity-50"
              aria-label={`${t(`actions.${s}`)} ${name}`} onClick={() => void onAct(entity, s)}>{t(`actions.${s}`)}</button>
          ))}
        </div>
      )}
      {off && <span className={`text-xs ${connClass.closed}`}>{stateLabel(t, entity)}</span>}
    </div>
  );
}
