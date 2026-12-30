import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, RepoPicker } from '@ologicos/sdk';
import { base, errText, parseEnvText, post, useAction, type ValidateResult } from '../useDocker';

export interface RepoLink { source: string; repo: string; ref: string; path: string }
export interface ComposeState { stackName: string; yaml: string; envText: string; secrets: string[]; repository?: RepoLink | null }
export const EMPTY_COMPOSE: ComposeState = { stackName: '', yaml: '', envText: '', secrets: [] };

export const composeBody = (s: ComposeState) => ({
  stackName: s.stackName.trim(), composeYaml: s.yaml, envVars: parseEnvText(s.envText, new Set(s.secrets)).map((e) => ({ key: e.key, value: e.value, isSecret: e.isSecret })),
  ...(s.repository ? { repository: { source: s.repository.source, repo: s.repository.repo, ref: s.repository.ref, path: s.repository.path } } : {}),
});

/** Éditeur monospace avec gouttière de numéros de ligne (défilement synchronisé). */
function CodeEditor({ value, onChange, testId, label, rows = 14 }: { value: string; onChange: (v: string) => void; testId: string; label: string; rows?: number }) {
  const gutter = useRef<HTMLPreElement>(null);
  const count = Math.max(rows, value.split('\n').length);
  return (
    <div className="flex overflow-hidden rounded border border-hud-border bg-hud-surface font-mono text-xs">
      <pre ref={gutter} aria-hidden className="select-none overflow-hidden border-r border-hud-border px-2 py-1 text-right text-hud-muted" style={{ lineHeight: '1.25rem' }}>{Array.from({ length: count }, (_, i) => i + 1).join('\n')}</pre>
      <textarea aria-label={label} data-testid={testId} spellCheck={false} wrap="off" rows={rows} value={value} className="min-w-0 flex-1 resize-y bg-transparent px-2 py-1 text-hud-text outline-none" style={{ lineHeight: '1.25rem' }}
        onChange={(e) => onChange(e.target.value)} onScroll={(e) => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop; }} />
    </div>
  );
}

export default function ComposeForm({ instanceId, value, onChange, busy, error, editing = false, onDeploy }: { editing?: boolean; instanceId: string; value: ComposeState; onChange: (s: ComposeState) => void; busy: boolean; error: string | null; onDeploy: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const set = (p: Partial<ComposeState>) => onChange({ ...value, ...p });
  const v = useAction(); const [res, setRes] = useState<ValidateResult | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [pick, setPick] = useState({ source: value.repository?.source ?? '', repo: value.repository?.repo ?? '', ref: value.repository?.ref ?? '' });
  const [path, setPath] = useState(value.repository?.path ?? 'compose.yaml');
  const git = useAction();
  const loadRepository = () => void git.run(() => post<{ composeYaml: string; repository: RepoLink }>(`${base(instanceId)}/stacks/load-repository`, { source: pick.source, repo: pick.repo, path: path.trim(), ...(pick.ref ? { ref: pick.ref } : {}) }))
    .then((r) => { if (r) { set({ yaml: r.composeYaml, repository: r.repository }); setRes(null); } });
  const validate = () => void v.run(() => post<ValidateResult>(`${base(instanceId)}/stacks/validate`, composeBody(value))).then((r) => r && setRes(r));
  const importFile = (f: File | undefined) => {
    if (!f || f.size > 262144) return;
    const rd = new FileReader(); rd.onload = () => { set({ yaml: String(rd.result ?? '') }); setRes(null); }; rd.readAsText(f);
  };
  const detail = (d: unknown) => (d && typeof d === 'object' ? Object.values(d as Record<string, unknown>).filter((x) => x !== null).join(' · ') : '');
  return (
    <form className="flex flex-col gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); onDeploy(); }} data-testid="dm-deploy-compose">
      <div className="flex items-end gap-2">
        <label className="flex flex-1 flex-col gap-1">{t('deploy.stackName')}<input className={inputClass} data-testid="dm-cs-name" readOnly={editing} value={value.stackName} onChange={(e) => set({ stackName: e.target.value })} /></label>
        <input ref={file} type="file" accept=".yml,.yaml,text/yaml" hidden data-testid="dm-cs-file" onChange={(e) => importFile(e.target.files?.[0])} />
        <Button type="button" onClick={() => file.current?.click()}>{t('deploy.importYml')}</Button>
      </div>
      <details className="rounded border border-hud-border p-2" open={!!value.repository}>
        <summary className="cursor-pointer">{t('deploy.repository.title')}</summary>
        <div className="mt-2 flex flex-col gap-2">
          <RepoPicker moduleId="docker-manager" value={pick} disabled={git.busy} onChange={setPick} />
          <div className="flex items-end gap-2">
            <label className="flex flex-1 flex-col gap-1">{t('deploy.repository.path')}<input className={inputClass} data-testid="dm-cs-path" value={path} onChange={(e) => setPath(e.target.value)} /></label>
            <Button type="button" data-testid="dm-cs-load-repo" disabled={git.busy || !pick.source || !pick.repo || !path.trim()} onClick={loadRepository}>{t('deploy.repository.load')}</Button>
          </div>
          <p className="text-xs text-hud-muted">{t('deploy.repository.hint')}</p>
          {value.repository && (
            <p className="flex flex-wrap items-center gap-2 text-xs" data-testid="dm-cs-link">
              <span className="font-mono">{value.repository.repo} · {value.repository.ref} · {value.repository.path}</span>
              <Button type="button" className="px-2 py-0.5 text-xs" onClick={() => set({ repository: null })}>{t('deploy.repository.unlink')}</Button>
            </p>)}
          {git.error && <p role="alert" className="text-hud-danger">{errText(t, git.error)}</p>}
        </div>
      </details>
      <label className="flex flex-col gap-1">{t('deploy.composeYaml')}
        <CodeEditor testId="dm-cs-yaml" label={t('deploy.composeYaml')} value={value.yaml} onChange={(yaml) => { set({ yaml }); setRes(null); }} /></label>
      <label className="flex flex-col gap-1">{t('deploy.envFile')}
        <CodeEditor testId="dm-cs-env" label={t('deploy.envFile')} rows={5} value={value.envText} onChange={(envText) => set({ envText })} />
        <span className="text-xs text-hud-muted">{t('deploy.envHint')}</span></label>
      <Button type="button" data-testid="dm-cs-validate" disabled={v.busy || !value.stackName.trim() || !value.yaml.trim()} onClick={validate}>{t('deploy.validate')}</Button>
      {v.error && <p role="alert" className="text-hud-danger">{errText(t, v.error)}</p>}
      {res && (
        <div data-testid="dm-cs-result" role="status" className="flex flex-col gap-1 rounded border border-hud-border p-2 text-xs">
          <p className={res.ok ? 'text-hud-ok' : 'text-hud-danger'}>{res.ok ? t('deploy.valid', { count: res.services.length }) : t('deploy.invalid')}</p>
          {res.errors.map((e, i) => <p key={`e${i}`} className="text-hud-danger">{errText(t, e.code)} {detail(e.detail)}</p>)}
          {res.warnings.map((w, i) => <p key={`w${i}`} className="text-hud-warn">{t(`warnings.${w.code}`, { defaultValue: w.code })} {detail(w.detail)}</p>)}
          {res.ports.length > 0 && <p className="text-hud-muted">{t('deploy.portsUsed')}: {res.ports.map((p) => `${p.hostPort}/${p.protocol}`).join(', ')}</p>}
        </div>)}
      {error && <p role="alert" className="text-hud-danger" data-testid="dm-cs-error">{errText(t, error)}</p>}
      <Button type="submit" data-testid="dm-cs-submit" disabled={busy || !value.stackName.trim() || !value.yaml.trim()}>{editing ? t('edit.submit') : t('deploy.submit')}</Button>
    </form>
  );
}
