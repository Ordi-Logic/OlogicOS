import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel } from '@ologicos/sdk';
import { base, errText, fmtC, fmtNum, fmtRpm, healthText, post, useAction, type Snapshot } from '../useServerOob';

export default function Thermal({ snapshot: s, instanceId, canAct, onChanged }: { snapshot: Snapshot; instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:server-oob');
  const fc = s.fanControl;
  const [mode, setMode] = useState<'auto' | 'manual'>(fc.mode);
  const [pct, setPct] = useState(fc.percent ?? 40);
  const act = useAction();
  useEffect(() => { setMode(fc.mode); if (fc.percent) setPct(fc.percent); }, [fc.mode, fc.percent]);
  const blocked = !fc.supported ? 'unsupported' : !fc.enabled ? 'disabled' : null;
  const apply = () => void act.run(() => post(`${base(instanceId)}/fans`, mode === 'auto' ? { mode } : { mode, percent: pct })).then((r) => { if (r) onChanged(); });
  return (
    <div className="flex flex-col gap-4" data-testid="oob-thermal">
      <HudPanel title={t('thermal.control')}>
        <div className="flex flex-col gap-3 p-3">
          <p className="text-sm">{t('thermal.current')} <b data-testid="oob-fan-mode" className={fc.mode === 'manual' ? 'text-hud-warn' : 'text-hud-ok'}>{fc.mode === 'manual' ? t('thermal.manualAt', { pct: fc.percent ?? '—' }) : t('thermal.auto')}</b></p>
          <p className="text-xs text-hud-muted" data-testid="oob-rule">{t('thermal.rule', { threshold: fc.thresholdC })}</p>
          {blocked && <p role="status" className="text-sm text-hud-warn">{t(`thermal.${blocked}`)}</p>}
          {fc.latched && <p role="alert" className="text-sm text-hud-danger" data-testid="oob-latched">{t('thermal.latched', { margin: 5 })}</p>}
          {fc.pending && <p role="alert" className="text-sm text-hud-danger">{t('thermal.pending')}</p>}
          <fieldset className="flex flex-wrap items-center gap-4" disabled={!canAct || !!blocked || act.busy}>
            <legend className="sr-only">{t('thermal.mode')}</legend>
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="oob-mode" checked={mode === 'auto'} onChange={() => setMode('auto')} />{t('thermal.auto')}</label>
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="oob-mode" checked={mode === 'manual'} onChange={() => setMode('manual')} />{t('thermal.manual')}</label>
            <label className="flex items-center gap-2 text-sm">
              <span className="hud-label">{t('thermal.speed')}</span>
              <input type="range" min={15} max={100} step={1} value={pct} disabled={mode !== 'manual'} onChange={(e) => setPct(Number(e.target.value))} aria-label={t('thermal.speed')} data-testid="oob-slider" />
              <output className="w-12 text-right tabular-nums">{pct} %</output>
            </label>
            <Button variant="primary" onClick={apply} data-testid="oob-fan-apply">{t('actions.apply')}</Button>
          </fieldset>
          {mode === 'manual' && <p className="text-xs text-hud-warn">{t('thermal.manualWarn')}</p>}
          {act.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error)}</p>}
        </div>
      </HudPanel>
      <div className="grid gap-4 lg:grid-cols-2">
        <HudPanel title={t('thermal.fans')}>
          <table className="w-full text-sm" data-testid="oob-fans">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('table.name')}</th><th>{t('table.rpm')}</th><th>{t('table.pwm')}</th><th>{t('table.status')}</th></tr></thead>
            <tbody>
              {s.fans.length === 0 && <tr><td className="px-3 py-2 text-hud-muted" colSpan={4}>{t('none')}</td></tr>}
              {s.fans.map((f) => (
                <tr key={f.name} className="border-t border-hud-border/50">
                  <td className="px-3 py-1.5">{f.name}</td><td className="tabular-nums">{fmtRpm(f.rpm, t)}</td><td className="tabular-nums">{f.pct === null ? '—' : `${fmtNum(f.pct)} %`}</td>
                  <td className={healthText(f.health)}>{f.health ? t(`health.${f.health}`) : '—'}</td>
                </tr>))}
            </tbody>
          </table>
        </HudPanel>
        <HudPanel title={t('thermal.temps')}>
          <table className="w-full text-sm" data-testid="oob-temps">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('table.name')}</th><th>{t('table.temp')}</th><th>{t('table.status')}</th></tr></thead>
            <tbody>
              {s.temps.length === 0 && <tr><td className="px-3 py-2 text-hud-muted" colSpan={3}>{t('none')}</td></tr>}
              {s.temps.map((x) => (
                <tr key={x.name} className="border-t border-hud-border/50">
                  <td className="px-3 py-1.5">{x.name}</td>
                  <td className={`tabular-nums ${x.kind !== 'exhaust' && x.celsius >= fc.thresholdC ? 'text-hud-danger' : ''}`}>{fmtC(x.celsius, t)}</td>
                  <td className={healthText(x.health)}>{x.health ? t(`health.${x.health}`) : '—'}</td>
                </tr>))}
            </tbody>
          </table>
        </HudPanel>
      </div>
    </div>
  );
}
