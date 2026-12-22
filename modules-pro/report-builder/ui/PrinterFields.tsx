import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { api, useLoad } from './api';
import type { PrintDelivery, PrinterOption } from './types';

export const DEFAULT_PRINT: PrintDelivery = { printerInstanceId: '', copies: 1, duplex: true, colorMode: 'auto' };

/** Imprimantes du module `printers` (actives, impression autorisée) avec leur statut en direct. Liste vide = module absent ou aucune imprimante. */
export function usePrinterOptions(instanceId: string | undefined): PrinterOption[] {
  return useLoad(instanceId, api.printers).data ?? [];
}

/** Sélecteur d'imprimante + copies, recto-verso, mode couleur : partagé par la livraison planifiée et le bouton « Imprimer » des archives. */
export default function PrinterFields({ value, onChange, printers }: { value: PrintDelivery; onChange: (v: PrintDelivery) => void; printers: PrinterOption[] }) {
  const { t } = useTranslation('mod:report-builder');
  const set = (p: Partial<PrintDelivery>) => onChange({ ...value, ...p });
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="rb-print-fields">
      <label className="flex flex-col gap-1 text-xs text-hud-muted sm:col-span-2">{t('print.printer')}
        <select className={inputClass} value={value.printerInstanceId} onChange={(e) => set({ printerInstanceId: e.target.value })} data-testid="rb-print-printer">
          <option value="">{printers.length ? '—' : t('print.noPrinters')}</option>
          {printers.map((p) => <option key={p.instanceId} value={p.instanceId} data-ready={p.ready}>{p.name}{p.location ? ` — ${p.location}` : ''} · {t(`print.state.${p.state}`)}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-hud-muted">{t('print.copies')}
        <input type="number" min={1} max={10} className={inputClass} value={value.copies} onChange={(e) => set({ copies: Math.min(10, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-hud-muted">{t('print.duplex')}
        <select className={inputClass} value={value.duplex ? 'yes' : 'no'} onChange={(e) => set({ duplex: e.target.value === 'yes' })}><option value="yes">{t('print.yes')}</option><option value="no">{t('print.no')}</option></select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-hud-muted sm:col-span-2">{t('print.color')}
        <select className={inputClass} value={value.colorMode} onChange={(e) => set({ colorMode: e.target.value as PrintDelivery['colorMode'] })}>
          <option value="auto">{t('print.colorAuto')}</option><option value="monochrome">{t('print.colorMono')}</option><option value="color">{t('print.colorColor')}</option>
        </select>
      </label>
    </div>
  );
}
