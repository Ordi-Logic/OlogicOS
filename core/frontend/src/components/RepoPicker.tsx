import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../auth/session';
import { inputClass } from './ui';

export interface RepoSelection { source: string; repo: string; ref: string }
interface Source { ref: string; moduleId: string; name: string }
/** Valeur de `ref` pour suivre la dernière release publiée (même convention que le cœur et les modules). */
export const LATEST_RELEASE = '@release';
interface Release { tag: string; name: string; prerelease: boolean }
interface Repo { fullName: string; private: boolean; defaultBranch: string | null }

/** Charge une route `git/*` du module ; une réponse arrivée après un changement de sélection est ignorée. */
function useGit<T>(url: string | null) {
  const [state, setState] = useState<{ url: string | null; data?: T; error?: string }>({ url: null });
  useEffect(() => {
    if (!url) return;
    let stale = false;
    apiFetch<T>(url).then((data) => { if (!stale) setState({ url, data }); }, (e: Error) => { if (!stale) setState({ url, error: e.message }); });
    return () => { stale = true; };
  }, [url]);
  return state.url === url && url ? state : { url };
}

/**
 * Sélecteur « instance Git → dépôt → branche ou release » des modules `git:consume`. Le jeton reste chez le module fournisseur : seules
 * des références sont manipulées ici.
 */
export function RepoPicker({ moduleId, value, onChange, disabled = false, releases = false }: {
  moduleId: string; value: RepoSelection; onChange: (next: RepoSelection) => void; disabled?: boolean;
  /** Propose aussi les releases ; le module consommateur doit accepter `ref = '@release'`. */
  releases?: boolean;
}) {
  const { t } = useTranslation();
  const base = `/api/modules/${moduleId}/git`;
  const sources = useGit<{ sources: Source[] }>(`${base}/sources`);
  const q = `source=${encodeURIComponent(value.source)}`;
  const repos = useGit<{ repos: Repo[]; truncated?: boolean }>(value.source ? `${base}/repos?${q}` : null);
  const branches = useGit<{ defaultBranch: string; branches: string[] }>(value.source && value.repo ? `${base}/branches?${q}&repo=${encodeURIComponent(value.repo)}` : null);
  const published = useGit<{ releases: Release[] }>(releases && value.source && value.repo ? `${base}/releases?${q}&repo=${encodeURIComponent(value.repo)}` : null);
  const [picked, setPicked] = useState<boolean | null>(null);
  const error = sources.error ?? repos.error ?? branches.error ?? published.error;

  if (sources.data && !sources.data.sources.length) return <p className="text-xs text-hud-muted">{t('repoPicker.none')}</p>;
  const list = repos.data?.repos ?? [];
  // La valeur enregistrée reste affichée même si la liste ne la contient pas (liste tronquée, tag saisi ailleurs).
  const names = value.repo && !list.some((r) => r.fullName === value.repo) ? [value.repo, ...list.map((r) => r.fullName)] : list.map((r) => r.fullName);
  const refs = branches.data?.branches ?? [];
  const refNames = value.ref && !refs.includes(value.ref) ? [value.ref, ...refs] : refs;
  const tags = published.data?.releases ?? [];
  // Sans choix explicite, le mode se déduit de la valeur enregistrée.
  const byRelease = releases && (value.ref === LATEST_RELEASE || (picked ?? (tags.some((r) => r.tag === value.ref) && !refs.includes(value.ref))));
  const pinned = value.ref && value.ref !== LATEST_RELEASE && !tags.some((r) => r.tag === value.ref) ? [{ tag: value.ref, name: '', prerelease: false }, ...tags] : tags;

  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('repoPicker.source')}</span>
        <select className={inputClass} value={value.source} disabled={disabled} data-testid="repo-source" onChange={(e) => { setPicked(null); onChange({ source: e.target.value, repo: '', ref: '' }); }}>
          <option value="">{t('repoPicker.choose')}</option>
          {(sources.data?.sources ?? []).map((s) => <option key={s.ref} value={s.ref}>{s.name} ({s.moduleId})</option>)}
        </select></label>
      <label className="flex min-w-64 flex-col gap-1 text-sm"><span className="hud-label">{t('repoPicker.repo')}</span>
        <select className={inputClass} value={value.repo} disabled={disabled || !value.source} data-testid="repo-name" onChange={(e) => { setPicked(null); onChange({ ...value, repo: e.target.value, ref: '' }); }}>
          <option value="">{value.source && !repos.data && !repos.error ? t('repoPicker.loading') : t('repoPicker.choose')}</option>
          {names.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        {repos.data?.truncated && <span className="text-xs text-hud-muted">{t('repoPicker.truncated')}</span>}</label>
      {releases && (
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('repoPicker.follow')}</span>
          <select className={inputClass} value={byRelease ? 'release' : 'branch'} disabled={disabled || !value.repo} data-testid="repo-mode"
            onChange={(e) => { const next = e.target.value === 'release'; setPicked(next); onChange({ ...value, ref: next ? LATEST_RELEASE : '' }); }}>
            <option value="branch">{t('repoPicker.branch')}</option>
            <option value="release">{t('repoPicker.release')}</option>
          </select></label>)}
      {byRelease ? (
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('repoPicker.release')}</span>
          <select className={inputClass} value={value.ref} disabled={disabled} data-testid="repo-release" onChange={(e) => onChange({ ...value, ref: e.target.value })}>
            <option value={LATEST_RELEASE}>{t('repoPicker.latestRelease')}</option>
            {pinned.map((r) => <option key={r.tag} value={r.tag}>{r.tag}{r.name && r.name !== r.tag ? ` — ${r.name}` : ''}{r.prerelease ? ` (${t('repoPicker.prerelease')})` : ''}</option>)}
          </select>
          {published.data && !tags.length && <span className="text-xs text-hud-muted">{t('repoPicker.noRelease')}</span>}</label>
      ) : (
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('repoPicker.branch')}</span>
          <select className={inputClass} value={value.ref} disabled={disabled || !value.repo} data-testid="repo-ref" onChange={(e) => onChange({ ...value, ref: e.target.value })}>
            <option value="">{branches.data ? t('repoPicker.defaultBranchNamed', { name: branches.data.defaultBranch }) : t('repoPicker.defaultBranch')}</option>
            {refNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select></label>
      )}
      {error && <p role="alert" className="w-full text-sm text-hud-danger">{t(`repoPicker.errors.${error}`, { defaultValue: error })}</p>}
    </div>
  );
}
