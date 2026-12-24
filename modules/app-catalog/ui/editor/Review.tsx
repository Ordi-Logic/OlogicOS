import { useState } from 'react';
import { Button } from '@ologicos/sdk';
import type { Issue, Method, Validation } from '../api';
import { useT } from '../common';
import { stepOf, uniqueIssues, type Step } from './model';

function Issues({ list, tone, onGo }: { list: Issue[]; tone: 'danger' | 'warn'; onGo: (s: Step) => void }) {
  const { t } = useT();
  return (
    <ul className={`flex flex-col gap-1 rounded-md border p-2 text-xs ${tone === 'danger' ? 'border-hud-danger/60 bg-hud-danger/10' : 'border-hud-warn/60 bg-hud-warn/10'}`}>
      {uniqueIssues(list).map((i) => {
        const step = stepOf(i.path);
        return (
          <li key={`${i.path}|${i.code}|${i.detail}`} className="flex items-center gap-2">
            <span className="flex-1"><span className={tone === 'danger' ? 'text-hud-danger' : 'text-hud-warn'}>{t(`issue.${i.code}`, { defaultValue: t('issue.other', { code: i.code }), detail: i.detail ?? '' })}</span>{i.path && <span className="ml-1 font-mono text-hud-muted">{i.path}</span>}</span>
            <button type="button" className="text-hud-primary underline" onClick={() => onGo(step)}>{t(`editor.step.${step}`)}</button>
          </li>
        );
      })}
    </ul>
  );
}

export function Review({ result, pending, onGo, onRefresh }: { result: Validation | undefined; pending: boolean; onGo: (s: Step) => void; onRefresh: () => void }) {
  const { t } = useT();
  const methods = Object.keys(result?.preview ?? {}) as Method[];
  const [tab, setTab] = useState<Method | null>(null);
  const shown = tab && methods.includes(tab) ? tab : methods[0];
  if (!result) return <div className="flex items-center gap-2 text-sm text-hud-muted">{t(pending ? 'editor.checking' : 'editor.checkFailed')}{!pending && <Button onClick={onRefresh}>{t('editor.checkAgain')}</Button>}</div>;
  return (
    <div className="flex flex-col gap-3">
      {result.ok ? <p role="status" className="text-sm text-hud-ok">{t('editor.valid')}</p> : <><p role="alert" className="text-sm text-hud-danger">{t('editor.invalid')}</p><Issues list={result.errors} tone="danger" onGo={onGo} /></>}
      {result.warnings.length > 0 && <Issues list={result.warnings} tone="warn" onGo={onGo} />}
      {shown && (
        <section className="flex flex-col gap-2">
          <h3 className="hud-label !text-hud-primary">{t('editor.preview')}</h3>
          <p className="text-xs text-hud-muted">{t('editor.previewHint')}</p>
          <div className="flex gap-1">{methods.map((m) => <Button key={m} aria-pressed={shown === m} variant={shown === m ? 'primary' : 'ghost'} onClick={() => setTab(m)}>{t(`method.${m}`)}</Button>)}</div>
          <pre data-testid="recipe-preview" className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2 text-xs">{result.preview![shown]}</pre>
        </section>
      )}
    </div>
  );
}
