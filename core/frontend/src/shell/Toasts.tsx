import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../components/Icon';
import { TOAST_MS, useNotifications, type ActionNotice } from '../store/notifications';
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
    <div role="alert" className={`hud-glass-strong animate-hud-in flex w-full items-start gap-2 rounded-lg border p-3 shadow-hud-glow ${severityClass(event.severity).border}`}>
      <Icon name="alert" size={18} className={severityClass(event.severity).text} />
      <div className="min-w-0 flex-1">
        <p className={`hud-label ${severityClass(event.severity).text}`}>{t(`events.severity.${event.severity}`)}</p>
        <p className="mt-0.5 break-words text-sm">{describe(event)}</p>
      </div>
      <button aria-label={t('common.close')} className="text-hud-muted hover:text-hud-text" onClick={() => dismiss(event.id)}><Icon name="x" size={14} /></button>
    </div>
  );
}

const NOTICE_MS = { success: 3000, error: TOAST_MS };

function Notice({ notice }: { notice: ActionNotice }) {
  const { t } = useTranslation();
  const dismiss = useNotifications((s) => s.dismissNotice);
  useEffect(() => {
    const id = setTimeout(() => dismiss(notice.id), NOTICE_MS[notice.kind]);
    return () => clearTimeout(id);
  }, [notice, dismiss]);
  const ok = notice.kind === 'success';
  return (
    <div role={ok ? 'status' : 'alert'} data-testid={`notice-${notice.kind}`} className={`hud-glass-strong animate-hud-in flex w-full items-center gap-2 rounded-lg border p-3 shadow-hud-glow ${ok ? 'border-hud-ok' : 'border-hud-danger'}`}>
      <Icon name={ok ? 'check' : 'alert'} size={18} className={ok ? 'text-hud-ok' : 'text-hud-danger'} />
      <p className="min-w-0 flex-1 break-words text-sm">{notice.message}</p>
      <button aria-label={t('common.close')} className="text-hud-muted hover:text-hud-text" onClick={() => dismiss(notice.id)}><Icon name="x" size={14} /></button>
    </div>
  );
}

export function Toasts() {
  const toasts = useNotifications((s) => s.toasts);
  const notices = useNotifications((s) => s.notices);
  return <div className="pointer-events-none fixed right-2 top-[calc(env(safe-area-inset-top)+3.5rem)] z-[9500] flex w-[min(20rem,calc(100vw-1rem))] flex-col gap-2 sm:right-4 [&>*]:pointer-events-auto" aria-live="polite">{notices.map((n) => <Notice key={n.id} notice={n} />)}{toasts.map((e) => <Toast key={e.id} event={e} />)}</div>;
}
