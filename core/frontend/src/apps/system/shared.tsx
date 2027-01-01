import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError } from '../../auth/session';

export interface PasswordPolicy { minLength: number; requireMixedCase: boolean; requireDigit: boolean; requireSymbol: boolean }
export interface Settings {
  general: { instanceName: string; timezone: string; defaultLanguage: 'fr' | 'en'; publicUrl: string; metricsRetentionDays: number; eventsRetentionDays: number };
  scheduler: { maxConcurrentJobs: number; defaultRequestTimeoutMs: number; jobTimeoutMs: number; breakerEnabled: boolean; breakerFailures: number; protocolLimits: { ssh: number; snmp: number; http: number; db: number } };
  security: { sessionDurationHours: number; auditRetentionDays: number; trustedDeviceDays: 0 | 7 | 14 | 30 | 90; maxIdleMinutes: number; require2faForAdmins: boolean; requireTotpForVaultReveal: boolean; allowBrowserExtension?: boolean; allowPublicSignup: boolean; passwordPolicy: PasswordPolicy };
  duo: { enabled: boolean; apiHost: string; ikey: string; skey: string };
  ai: { confirmDestructiveTools: boolean };
  modules: { hidden: string[] };
  updater: { enabled: boolean; githubRepo: string; githubToken: string; releaseChannel: 'stable' | 'prerelease'; checkIntervalHours: number; updateMode: 'manual' | 'auto-patch' | 'auto-minor' | 'auto-all'; maintenanceWindow: { enabled: boolean; startHour: number; endHour: number }; backupBeforeUpdate: boolean; cascadeSatellites?: boolean };
  backup: { enabled: boolean; destination: string; folder: string; intervalHours: number; retention: number; passphrase: string };
  notifications: { enabled: boolean; channel: 'discord' | 'slack' | 'gotify' | 'ntfy' | 'voipms'; url: string; minSeverity: 'warning' | 'error' | 'critical'; voipmsInstanceId: string; smsTo: string };
}
export interface SettingsView { settings: Settings; overrides: Record<string, Record<string, unknown>>; defaults: Settings; rev: number; updatedAt: string | null }

const QK = ['system-settings'];
export const useSettings = () => useQuery({ queryKey: QK, queryFn: () => apiFetch<SettingsView>('/api/system/settings') });

/** PATCH partiel des paramètres ; `null` rétablit la valeur d'environnement. */
export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Record<string, Record<string, unknown>>) => apiFetch<SettingsView>('/api/system/settings', { method: 'PATCH', json: patch }),
    onSuccess: (v) => qc.setQueryData(QK, v),
  });
}

/** Message d'erreur traduit : codes serveur (last_admin…) et règles de mot de passe. */
export function errText(t: TFunction, e: unknown): string {
  if (!(e instanceof ApiError)) return t('system.errors.generic');
  if (e.details.length && e.details.every((d) => ['min_length', 'mixed_case', 'digit', 'symbol'].includes(d))) {
    return `${t('system.errors.weak_password')} ${e.details.map((d) => t(`system.pwRules.${d}`)).join(', ')}`;
  }
  return t(`system.errors.${e.message}`, { defaultValue: t('system.errors.generic') });
}

export function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="mb-6">
      <h3 className="mb-1 text-sm font-semibold tracking-wide text-hud-primary">{title}</h3>
      {hint && <p className="mb-3 text-xs text-hud-muted">{hint}</p>}
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

export const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <label className="flex flex-col gap-1"><span className="hud-label">{label}</span>{children}{hint && <span className="text-xs text-hud-muted">{hint}</span>}</label>
);

export const Notice = ({ kind, children }: { kind: 'ok' | 'error'; children: React.ReactNode }) => (
  <p role={kind === 'error' ? 'alert' : 'status'} className={`text-xs ${kind === 'error' ? 'text-hud-danger' : 'text-hud-ok'}`}>{children}</p>
);

export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MiB` : `${(n / 1073741824).toFixed(2)} GiB`);
