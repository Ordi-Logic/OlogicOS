import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, StatusDot, useAuthRole, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { api, downloadExport, MODULE_ID, useLoad, useReportInstance } from './api';
import type { Lang } from './types';

/** Vue bureau : 3 derniers rapports (Ouvrir / PDF), « Générer maintenant » des favoris, prochains rapports planifiés. */
export default function Widget({ instanceId, compact = false }: WidgetProps) {
  const { t, i18n } = useTranslation('mod:report-builder');
  const lang: Lang = i18n.language?.startsWith('en') ? 'en' : 'fr';
  const inst = useReportInstance(instanceId);
  const canWrite = useAuthRole(['admin', 'operator']);
  const open = useOpenWorkspace();
  const ov = useLoad(inst?.id, api.overview);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  const iid = inst?.id;

  const gen = async (id: string) => {
    if (!iid) return;
    setBusy(id); setErr(false);
    try { const r = await api.generate(iid, id, { periodDays: 7, lang }); await ov.reload(); open(MODULE_ID, { instanceId: iid, prompt: `archive:${r.id}` }); } catch { setErr(true); } finally { setBusy(null); }
  };
  const pdf = (id: string) => { if (iid) downloadExport(iid, id, 'pdf', lang).catch(() => setErr(true)); };
  const nm = (n: { fr: string; en: string }) => n[lang] ?? n.en;
  const d = ov.data;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto p-2 text-sm text-hud-text" data-testid="rb-widget">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-hud-primary">{t('widget.title')}</span>
        {inst && <StatusDot status={inst.status} label={false} />}
        <Button onClick={() => open(MODULE_ID, { instanceId: iid })}>{t('widget.openApp')}</Button>
      </div>
      {ov.error && <p className="text-xs text-hud-danger">{t('loadError')}</p>}
      {err && <p className="text-xs text-hud-danger" role="alert">{t('library.generateError')}</p>}
      {!d && !ov.error && <p className="text-xs text-hud-muted">{t('loading')}</p>}
      {d && <>
        <section aria-label={t('widget.recent')}>
          <h3 className="text-xs uppercase text-hud-muted">{t('widget.recent')}</h3>
          {!d.recent.length && <p className="text-xs text-hud-muted" data-testid="rb-widget-empty">{t('widget.none')}</p>}
          <ul className="flex flex-col gap-1">
            {d.recent.map((a) => (
              <li key={a.id} className="flex items-center gap-1 rounded-md border border-hud-border px-2 py-1">
                <span className="min-w-0 flex-1"><span className="block truncate text-hud-primary">{a.templateName ? nm(a.templateName) : a.templateSnapshot ? nm(a.templateSnapshot.name) : t('widget.unnamed')}</span><span className="text-xs text-hud-muted">{new Date(a.generatedAt).toLocaleString(lang)}</span></span>
                <Button onClick={() => open(MODULE_ID, { instanceId: iid, prompt: `archive:${a.id}` })}>{t('widget.open')}</Button>
                <Button onClick={() => pdf(a.id)}>{t('archives.pdf')}</Button>
              </li>
            ))}
          </ul>
        </section>
        {canWrite && !compact && d.favorites.length > 0 && (
          <section aria-label={t('widget.favorites')}>
            <h3 className="text-xs uppercase text-hud-muted">{t('widget.favorites')}</h3>
            <div className="flex flex-wrap gap-1">{d.favorites.map((f) => <Button key={f.id} variant="primary" disabled={busy !== null} onClick={() => gen(f.id)}>{busy === f.id ? t('library.generating') : `${t('widget.generateNow')} · ${nm(f.name)}`}</Button>)}</div>
          </section>
        )}
        {!compact && d.upcoming.length > 0 && (
          <section aria-label={t('widget.upcoming')}>
            <h3 className="text-xs uppercase text-hud-muted">{t('widget.upcoming')}</h3>
            <ul className="text-xs text-hud-muted">{d.upcoming.map((u) => <li key={u.templateId}>{nm(u.name)} — {new Date(u.at).toLocaleString(lang)}</li>)}</ul>
          </section>
        )}
      </>}
    </div>
  );
}
