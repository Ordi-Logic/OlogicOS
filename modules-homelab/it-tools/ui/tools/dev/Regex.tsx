import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { Area, ErrorBox, Field, Note } from '../../components/common';
import type { RegexMatch, RegexResult } from '../../lib/regex';

const FLAGS = ['g', 'i', 'm'] as const;

function highlight(text: string, matches: RegexMatch[]): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  matches.forEach((m, i) => {
    if (m.index < at || m.end === m.index) return;
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(<mark key={i} className={`rounded-sm text-hud-text ${i % 2 ? 'bg-hud-warn/30' : 'bg-hud-accent/30'}`}>{text.slice(m.index, m.end)}</mark>);
    at = m.end;
  });
  out.push(text.slice(at));
  return out;
}

export default function Regex() {
  const { t } = useTranslation('mod:it-tools');
  const [pattern, setPattern] = useState('');
  const [flags, setFlags] = useState('g');
  const [text, setText] = useState('');
  const [result, setResult] = useState<RegexResult | 'timeout' | null>(null);

  // Exécution dans un Web Worker : un motif catastrophique (ReDoS) est interrompu sans figer le bureau.
  useEffect(() => {
    if (!pattern) { setResult(null); return; }
    let worker: Worker | null = null;
    let timeout: ReturnType<typeof setTimeout>;
    const debounce = setTimeout(() => {
      worker = new Worker(new URL('../../lib/regex.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<RegexResult>) => { clearTimeout(timeout); setResult(e.data); worker?.terminate(); };
      timeout = setTimeout(() => { worker?.terminate(); setResult('timeout'); }, 3000);
      worker.postMessage({ pattern, flags, text });
    }, 200);
    return () => { clearTimeout(debounce); clearTimeout(timeout); worker?.terminate(); };
  }, [pattern, flags, text]);

  const ok = result && result !== 'timeout' && result.ok ? result : null;
  return (
    <div className="flex flex-col gap-3">
      <Field label={t('regex.pattern')}><input className={`${inputClass} font-mono`} value={pattern} spellCheck={false} onChange={(e) => setPattern(e.target.value)} /></Field>
      <div role="group" aria-label={t('regex.flags')} className="flex flex-wrap gap-1">
        {FLAGS.map((f) => {
          const on = flags.includes(f);
          return <Button key={f} variant={on ? 'primary' : 'ghost'} aria-pressed={on} className="!px-2.5 !py-1 !text-xs" onClick={() => setFlags(on ? flags.replace(f, '') : flags + f)}><code>{f}</code>{t(`regex.flag_${f}`)}</Button>;
        })}
      </div>
      <Area label={t('regex.text')} value={text} onChange={setText} rows={7} />
      {result === 'timeout' && <ErrorBox>{t('errors.regexTimeout')}</ErrorBox>}
      {result && result !== 'timeout' && !result.ok && <ErrorBox>{result.error}</ErrorBox>}
      {ok && (
        <>
          <p className="text-xs text-hud-muted" role="status">{t('regex.count', { count: ok.matches.length })}</p>
          {ok.truncated && <Note>{t('regex.truncated')}</Note>}
          {text && <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2 font-mono text-xs" data-testid="it-regex-highlight">{highlight(text, ok.matches)}</pre>}
          <ul className="flex flex-col gap-1">
            {ok.matches.slice(0, 100).map((m, i) => (
              <li key={i} className="rounded-md border border-hud-border bg-hud-bg/40 px-2 py-1 text-xs">
                <span className="text-hud-muted">#{i + 1} @{m.index}</span> <code className="break-all text-hud-primary">{m.text}</code>
                {m.groups.length > 0 && (
                  <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3">
                    {m.groups.map((g) => <div key={g.name} className="contents"><dt className="text-hud-muted">{t('regex.group', { name: g.name })}</dt><dd className="break-all font-mono">{g.value ?? '—'}</dd></div>)}
                  </dl>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
