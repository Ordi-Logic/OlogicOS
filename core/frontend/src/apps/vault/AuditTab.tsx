import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { inputClass } from '../../components/ui';
import { vaultApi } from './api';

const ACTIONS = ['REVEAL', 'CREATE', 'UPDATE', 'DELETE', 'GENERATE', 'ATTACH', 'TEST', 'VISIBILITY_CHANGE', 'TOTP_CODE'];

export function AuditTab() {
  const { t, i18n } = useTranslation();
  const [f, setF] = useState({ action: '', username: '', from: '', to: '' });
  const query: Record<string, string> = {};
  if (f.action) query.action = f.action;
  if (f.username.trim()) query.username = f.username.trim();
  if (f.from) query.from = new Date(`${f.from}T00:00:00`).toISOString();
  if (f.to) query.to = new Date(`${f.to}T23:59:59`).toISOString();
  const { data: rows = [], isLoading, isError } = useQuery({ queryKey: ['vault', 'audit', query], queryFn: () => vaultApi.audit(query) });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1"><span className="hud-label">{t('vault.audit.action')}</span>
          <select className={inputClass} value={f.action} onChange={set('action')}>
            <option value="">{t('vault.audit.all')}</option>
            {ACTIONS.map((a) => <option key={a} value={a}>{t(`vault.audit.actions.${a}`)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1"><span className="hud-label">{t('vault.audit.user')}</span><input className={inputClass} value={f.username} onChange={set('username')} /></label>
        <label className="flex flex-col gap-1"><span className="hud-label">{t('vault.audit.from')}</span><input className={inputClass} type="date" value={f.from} onChange={set('from')} /></label>
        <label className="flex flex-col gap-1"><span className="hud-label">{t('vault.audit.to')}</span><input className={inputClass} type="date" value={f.to} onChange={set('to')} /></label>
      </div>
      {isError && <p role="alert" className="text-xs text-hud-danger">{t('common.error')}</p>}
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p> : rows.length === 0 ? <p className="text-sm text-hud-muted">{t('vault.audit.empty')}</p> : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="hud-label text-left">
                <th className="py-1.5 pr-2 font-normal">{t('vault.audit.date')}</th>
                <th className="px-2 font-normal">{t('vault.audit.user')}</th>
                <th className="px-2 font-normal">{t('vault.audit.action')}</th>
                <th className="px-2 font-normal">{t('vault.audit.credential')}</th>
                <th className="px-2 font-normal">{t('vault.audit.result')}</th>
                <th className="pl-2 font-normal">{t('vault.audit.ip')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.timestamp}-${i}`} className="border-t border-hud-border/60">
                  <td className="py-1.5 pr-2 whitespace-nowrap">{new Date(r.timestamp).toLocaleString(i18n.language)}</td>
                  <td className="px-2">{r.username ?? '—'}</td>
                  <td className="px-2">{t(`vault.audit.actions.${r.action}`, { defaultValue: r.action })}</td>
                  <td className="px-2">{r.credentialLabel ?? r.credentialId ?? '—'}</td>
                  <td className={`px-2 ${r.outcome === 'success' ? 'text-hud-ok' : 'text-hud-danger'}`}>{r.outcome === 'success' ? t('vault.audit.success') : t(`vault.errors.${r.reason}`, { defaultValue: r.reason ?? t('vault.audit.failure') })}</td>
                  <td className="pl-2">{r.ipAddress ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
