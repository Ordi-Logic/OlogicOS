import { useTranslation } from 'react-i18next';
import { IntegrationPicker, inputClass } from '@ologicos/sdk';
import PrinterFields, { DEFAULT_PRINT, usePrinterOptions } from './PrinterFields';
import type { Delivery } from './types';

const EMPTY: Delivery = { format: 'pdf', storage: [], email: null, notify: [], print: null };
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
export const parseRecipients = (s: string) => s.split(/[,;\s]+/).filter(Boolean);
export const recipientsValid = (s: string) => parseRecipients(s).every((x) => EMAIL.test(x));

/** Contenu (sans cadre : le conteneur repliable est fourni par le constructeur) de la livraison automatique du rapport : instances de stockage / courriel / notification du hub d'intégrations (Paramètres système). */
export default function DeliveryPanel({ value, onChange, instanceId }: { value: Delivery | null | undefined; onChange: (d: Delivery | null) => void; instanceId?: string }) {
  const { t } = useTranslation('mod:report-builder');
  const d = value ?? EMPTY;
  const printers = usePrinterOptions(instanceId);
  const set = (p: Partial<Delivery>) => {
    const n = { ...d, ...p };
    onChange(n.storage.length || n.email || n.notify.length || n.print ? n : null);
  };
  const recipients = d.email?.to.join(', ') ?? '';
  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="rb-delivery">
        <p className="text-xs text-hud-muted">{t('delivery.hint')}</p>
        <label className="flex flex-col gap-1 text-xs text-hud-muted">{t('delivery.format')}
          <select className={inputClass} value={d.format} onChange={(e) => set({ format: e.target.value as Delivery['format'] })}>
            <option value="pdf">PDF</option><option value="html">HTML</option>
          </select>
        </label>
        <IntegrationPicker category="storage" multiple label={t('delivery.storage')} value={d.storage} onChange={(storage) => set({ storage })} />
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!d.email} onChange={(e) => onChange({ ...d, email: e.target.checked ? { instanceId: '', to: [] } : null })} />{t('delivery.emailEnable')}</label>
          {d.email && (
            <div className="grid grid-cols-1 gap-2 pl-6">
              <IntegrationPicker category="email" label={t('delivery.emailInstance')} value={d.email.instanceId ? [d.email.instanceId] : []} onChange={(ids) => onChange({ ...d, email: { ...d.email!, instanceId: ids[0] ?? '' } })} />
              <label className="flex flex-col gap-1 text-xs text-hud-muted">{t('delivery.recipients')}
                <input className={inputClass} value={recipients} placeholder="a@exemple.ca, b@exemple.ca" aria-invalid={!recipientsValid(recipients)}
                  onChange={(e) => onChange({ ...d, email: { ...d.email!, to: parseRecipients(e.target.value) } })} />
                <span>{t('delivery.recipientsHint')}</span>
              </label>
            </div>
          )}
        </div>
        <IntegrationPicker category="notification" multiple label={t('delivery.notify')} value={d.notify} onChange={(notify) => set({ notify })} />
        {(printers.length > 0 || d.print) && (
          <div className="flex flex-col gap-2" data-testid="rb-delivery-print">
            <label className="flex items-center gap-2"><input type="checkbox" checked={!!d.print} onChange={(e) => (e.target.checked ? onChange({ ...d, print: { ...DEFAULT_PRINT, printerInstanceId: printers.find((p) => p.ready)?.instanceId ?? printers[0]?.instanceId ?? '' } }) : set({ print: null }))} />{t('delivery.printEnable')}</label>
            {d.print && <div className="pl-6"><p className="mb-2 text-xs text-hud-muted">{t('delivery.printHint')}</p><PrinterFields value={d.print} printers={printers} onChange={(print) => onChange({ ...d, print })} /></div>}
          </div>)}
      </div>
  );
}
