import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../components/Icon';
import { TOAST_MS, useNotifications } from '../store/notifications';
import { severityClass, useDescribeEvent } from './eventText';
import type { SystemEvent } from '../types';

function Toast({ event }: { event: SystemEvent }) {
  const { t } = useTranslation();
  const describe = useDescribeEvent();
  const dismiss = useNotifications((s) => s.dismissToast);
  useEffect(() => {
    const id = setTimeout(() => dismiss(event.id), TOAST_MS);
    return () => clearTimeout(id);
  }, [event.id, dismiss]);
  return (
    <div role="alert" className={`hud-glass-strong animate-hud-in flex w-80 items-start gap-2 rounded-lg border p-3 shadow-hud-glow ${severityClass(event.severity).border}`}>
      <Icon name="alert" size={18} className={severityClass(event.severity).text} />
      <div className="min-w-0 flex-1">
        <p className={`hud-label ${severityClass(event.severity).text}`}>{t(`events.severity.${event.severity}`)}</p>
        <p className="mt-0.5 break-words text-sm">{describe(event)}</p>
      </div>
      <button aria-label={t('common.close')} className="text-hud-muted hover:text-hud-text" onClick={() => dismiss(event.id)}><Icon name="x" size={14} /></button>
    </div>
  );
}

export function Toasts() {
  const toasts = useNotifications((s) => s.toasts);
  return <div className="pointer-events-none fixed right-4 top-14 z-[9500] flex flex-col gap-2 [&>*]:pointer-events-auto" aria-live="polite">{toasts.map((e) => <Toast key={e.id} event={e} />)}</div>;
}
