import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Sparkline, apiFetch } from '@ologicos/sdk';
import { base } from '../useHomeAssistant';

interface History { entityId: string; hours: number; numeric: boolean; points: { t: number; v?: number; s?: string }[] }

/** Courbe de tendance d'un capteur numérique (historique REST réduit côté serveur à ≤ 300 points). */
export default function HistoryChart({ instanceId, entityId, hours = 24, unit, label, height = 40 }: { instanceId: string; entityId: string; hours?: number; unit?: string; label: string; height?: number }) {
  const { t, i18n } = useTranslation('mod:home-assistant');
  const [h, setH] = useState<History | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let ok = true;
    setH(null); setError(false);
    apiFetch<History>(`${base(instanceId)}/history?entityId=${encodeURIComponent(entityId)}&hours=${hours}`).then((r) => ok && setH(r)).catch(() => ok && setError(true));
    return () => { ok = false; };
  }, [instanceId, entityId, hours]);
  if (error) return <p className="text-xs text-hud-muted">{t('dashboard.historyError')}</p>;
  const values = (h?.points ?? []).map((p) => (typeof p.v === 'number' ? p.v : null));
  const nums = values.filter((v): v is number => v !== null);
  const fmt = (n: number) => `${n.toLocaleString(i18n.language, { maximumFractionDigits: 1 })}${unit ? ` ${unit}` : ''}`;
  return (
    <div data-testid="ha-history">
      <Sparkline values={values} label={label} height={height} className="text-hud-accent" />
      {nums.length > 1 && <div className="flex justify-between text-xs tabular-nums text-hud-muted"><span>{fmt(Math.min(...nums))}</span><span>{fmt(Math.max(...nums))}</span></div>}
    </div>
  );
}
