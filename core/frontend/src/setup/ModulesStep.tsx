import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui';
import { SetupError, setupFetch, type SetupModule, type SetupModules, type SetupModulesStatus } from './api';

const EDITIONS = ['homelab', 'pro', 'enterprise'] as const;
const POLL_MS = 2000;

export interface ModulesStepStatus { dirty: boolean; busy: boolean }
interface Props {
  profile: string;
  /** Lot déjà lancé avant un rechargement de la page : on en reprend le suivi. */
  resumeId: string | null;
  /** Des saisies (compte, équipements) seraient perdues au rechargement. */
  warnLoss: boolean;
  /** Mémorise les saisies non sensibles avant tout rechargement. */
  persist: (step: 'modules' | 'admin', historyId: string | null) => void;
  onStatus: (s: ModulesStepStatus) => void;
}

/** Choix des modules optionnels : cases cochées = modules voulus. Appliquer lance un lot du catalogue puis recharge la page. */
export function ModulesStep({ profile, resumeId, warnLoss, persist, onStatus }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'en' ? 'en' : 'fr';
  const { data, isError, refetch } = useQuery({ queryKey: ['setup-modules'], queryFn: () => setupFetch<SetupModules>('modules'), retry: false, staleTime: 0 });
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [batch, setBatch] = useState<{ id: string | null } | null>(resumeId ? { id: resumeId } : null);
  const [progress, setProgress] = useState<{ step: string; percent: number }>({ step: 'checking', percent: 0 });
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const persistRef = useRef(persist); persistRef.current = persist;

  // Un lot tourne déjà (autre onglet, réparation au démarrage) : attendre sa fin.
  useEffect(() => { if (data?.running) setBatch((b) => b ?? { id: null }); }, [data?.running]);

  useEffect(() => {
    if (!batch) return undefined;
    const timer = setInterval(() => {
      setupFetch<SetupModulesStatus>('modules/status').then(({ running, last }) => {
        if (running) { setProgress(running); return; }
        if (batch.id && (last?.historyId !== batch.id || last.status === 'running')) return;
        clearInterval(timer);
        if (!batch.id || last!.status === 'completed') { persistRef.current(batch.id ? 'admin' : 'modules', null); window.location.reload(); return; }
        persistRef.current('modules', null);
        setFailure(last!.status === 'rolled_back' ? 'ROLLED_BACK' : last!.code ?? 'generic');
        setBatch(null); setOverrides({}); void refetch();
      }).catch(() => { /* serveur en cours de redémarrage */ });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [batch, refetch]);

  const preset = data?.presets[profile] ?? [];
  const checked = (m: SetupModule) => (m.local ? true : overrides[m.id] ?? (m.installed || (preset.includes(m.id) && m.compatible && !!m.sha)));
  const locked = !!batch || sending || !!data?.blocked;
  const install = data && !data.blocked ? data.modules.filter((m) => !m.installed && checked(m)) : [];
  const remove = data && !data.blocked ? data.modules.filter((m) => m.installed && !checked(m)) : [];
  const dirty = install.length + remove.length > 0;
  const busy = !!batch || sending;
  useEffect(() => { onStatus({ dirty, busy }); }, [dirty, busy, onStatus]);

  const names = useMemo(() => new Map((data?.modules ?? []).map((m) => [m.id, m.name[lang]])), [data, lang]);
  const code = (c: string) => t(`wizard.modules.codes.${c}`, { defaultValue: t('wizard.modules.codes.generic') });

  async function apply() {
    setSending(true); setFailure(null);
    persist('modules', null);
    try {
      const expect = Object.fromEntries(install.filter((m) => m.sha).map((m) => [m.edition, m.sha!]));
      const { historyId } = await setupFetch<{ historyId: string }>('modules', { json: { install: install.map((m) => m.id), remove: remove.map((m) => m.id), expect } });
      persist('modules', historyId);
      setProgress({ step: 'checking', percent: 0 }); setBatch({ id: historyId });
    } catch (e) {
      setFailure(e instanceof SetupError ? e.code : 'generic');
      void refetch();
    } finally { setSending(false); }
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold text-hud-primary">{t('wizard.modules.heading')}</h2>
        <p className="text-sm text-hud-muted">{t('wizard.modules.intro')}</p>
      </div>
      {isError && <p role="alert" className="text-sm text-hud-warn">{t('wizard.modules.unavailable')}</p>}
      {!data && !isError && <p role="status" className="text-sm text-hud-muted">{t('auth.loading')}</p>}
      {data?.blocked && <p role="alert" className="text-sm text-hud-warn">{code(data.blocked)}</p>}
      {data?.errors.map((e) => <p key={e.edition} className="text-xs text-hud-warn">{t('wizard.modules.sourceError', { edition: t(`wizard.modules.edition.${e.edition}`), code: e.code })}</p>)}
      {failure && <p role="alert" className="text-sm text-hud-danger">{code(failure)}</p>}

      {batch && (
        <section className="flex flex-col gap-2 rounded-md border border-hud-accent p-3" aria-live="polite">
          <p className="text-sm">{t(`wizard.modules.steps.${progress.step}`, { defaultValue: progress.step })}</p>
          <div className="h-1.5 overflow-hidden rounded bg-hud-border/50" role="progressbar" aria-label={t('wizard.modules.heading')} aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-hud-accent transition-all" style={{ width: `${progress.percent}%` }} />
          </div>
          <p className="text-xs text-hud-muted">{t('wizard.modules.wait')}</p>
        </section>
      )}

      {data && !batch && (
        <div className="flex max-h-80 flex-col gap-3 overflow-auto pr-1">
          {EDITIONS.map((edition) => {
            const list = data.modules.filter((m) => m.edition === edition);
            if (!list.length) return null;
            return (
              <fieldset key={edition}>
                <legend className="hud-label mb-1">{t(`wizard.modules.edition.${edition}`)}</legend>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {list.map((m) => (
                    <li key={m.id} className={`rounded-md border p-2 ${checked(m) ? 'border-hud-accent bg-hud-accent/10' : 'border-hud-border'}`}>
                      <label className="flex cursor-pointer items-start gap-2 text-sm">
                        <input type="checkbox" className="mt-1 accent-[var(--hud-accent)]" checked={checked(m)} disabled={locked || m.local || (!m.installed && (!m.compatible || !m.sha))}
                          onChange={(e) => setOverrides((o) => ({ ...o, [m.id]: e.target.checked }))} />
                        <span className="min-w-0">
                          <span className="block font-medium text-hud-text">{m.name[lang]}</span>
                          <span className="block text-xs text-hud-muted">{m.description[lang]}</span>
                          {m.interactions.length > 0 && <span className="block text-xs text-hud-muted" title={m.interactions.map((i) => i.note[lang]).join('\n')}>{t('wizard.modules.interacts', { list: m.interactions.map((i) => names.get(i.module) ?? i.module).join(', ') })}</span>}
                          {m.local && <span className="block text-xs text-hud-muted">{t('wizard.modules.local')}</span>}
                          {!m.compatible && !m.installed && <span className="block text-xs text-hud-warn">{t('wizard.modules.codes.CORE_TOO_OLD')}</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            );
          })}
        </div>
      )}

      {dirty && !batch && (
        <section className="flex flex-col gap-2 rounded-md border border-hud-accent p-3" aria-label={t('wizard.modules.review')}>
          {install.length > 0 && <p className="text-sm text-hud-ok">{t('wizard.modules.toInstall', { list: install.map((m) => m.name[lang]).join(', ') })}</p>}
          {remove.length > 0 && <p className="text-sm text-hud-danger">{t('wizard.modules.toRemove', { list: remove.map((m) => m.name[lang]).join(', ') })}</p>}
          <p className="text-xs text-hud-muted">{t('wizard.modules.restart')}</p>
          {warnLoss && <p className="text-xs text-hud-warn">{t('wizard.modules.loss')}</p>}
          <div className="flex justify-end"><Button variant="primary" disabled={sending} onClick={() => void apply()}>{t('wizard.modules.apply')}</Button></div>
        </section>
      )}
    </div>
  );
}
