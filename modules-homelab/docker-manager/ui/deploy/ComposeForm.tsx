import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { base, errText, parseEnvText, post, useAction, type ValidateResult } from '../useDocker';

export interface ComposeState { stackName: string; yaml: string; envText: string; secrets: string[] }
export const EMPTY_COMPOSE: ComposeState = { stackName: '', yaml: '', envText: '', secrets: [] };

export const composeBody = (s: ComposeState) => ({
  stackName: s.stackName.trim(), composeYaml: s.yaml, envVars: parseEnvText(s.envText, new Set(s.secrets)).map((e) => ({ key: e.key, value: e.value, isSecret: e.isSecret })),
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
