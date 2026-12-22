import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, apiFetch, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, post, sevText, useAction, type SelEntry, type Severity } from '../useServerOob';

const LEVELS: Severity[] = ['info', 'warning', 'critical'];

export default function Sel({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:server-oob');
  const [entries, setEntries] = useState<SelEntry[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [min, setMin] = useState<Severity>('info');
  const [q, setQ] = useState('');
  const [confirm, setConfirm] = useState(false);
  const clear = useAction();
  const load = useCallback(async () => {
    try { setEntries((await apiFetch<{ entries: SelEntry[] }>(`${base(instanceId)}/sel`)).entries); setFailed(null); }
    catch (e) { setFailed(e instanceof Error ? e.message : 'error'); }
  }, [instanceId]);
  useEffect(() => { setEntries(null); void load(); }, [load]);
  const shown = useMemo(() => (entries ?? []).filter((e) => LEVELS.indexOf(e.severity) >= LEVELS.indexOf(min) && (!q || `${e.message} ${e.sensor ?? ''}`.toLowerCase().includes(q.toLowerCase()))), [entries, min, q]);
  return (
    <HudPanel title={t('sel.title')} actions={<Button onClick={() => void load()}>{t('refresh')}</Button>}>
      <div className="flex flex-col gap-3 p-3" data-testid="oob-sel">
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={t('sel.minSeverity')} className={`${inputClass} !w-auto`} value={min} onChange={(e) => setMin(e.target.value as Severity)}>
            {LEVELS.map((l) => <option key={l} value={l}>{t(`sel.severity.${l}`)}</option>)}
          </select>
          <input aria-label={t('sel.search')} placeholder={t('sel.search')} className={`${inputClass} !w-56`} value={q} onChange={(e) => setQ(e.target.value)} />
          <Button className="ml-auto" disabled={!canAct} onClick={() => setConfirm(true)} data-testid="oob-sel-clear">{t('sel.clear')}</Button>
        </div>
        {failed && <p role="alert" className="text-sm text-hud-danger">{errText(t, failed)}</p>}
        {entries === null && !failed && <p className="text-sm text-hud-muted">{t('loading')}</p>}
        {entries !== null && shown.length === 0 && <p className="text-sm text-hud-muted">{t('none')}</p>}
        <ul className="flex flex-col" data-testid="oob-sel-list">
          {shown.map((e) => (
            <li key={`${e.id}-${e.created}`} className="flex gap-3 border-t border-hud-border/50 py-1.5 text-sm first:border-0">
              <span className={`w-20 shrink-0 text-xs uppercase ${sevText[e.severity]}`}>{t(`sel.severity.${e.severity}`)}</span>
              <span className="w-44 shrink-0 text-xs tabular-nums text-hud-muted">{e.created ? new Date(e.created).toLocaleString(i18n.language) : '—'}</span>
              <span>{e.message}</span>
            </li>))}
        </ul>
      </div>
      {confirm && (
        <ConfirmDialog title={t('sel.clearTitle')} warning={t('sel.clearWarn')} confirmLabel={t('sel.clear')} busy={clear.busy} error={errText(t, clear.error)}
          onCancel={() => setConfirm(false)}
          onConfirm={() => void clear.run(() => post(`${base(instanceId)}/sel/clear`)).then((r) => { if (r) { setConfirm(false); void load(); } })} />)}
    </HudPanel>
  );
}
