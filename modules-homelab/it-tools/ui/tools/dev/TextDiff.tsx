import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Area, CopyButton, ErrorBox, Note, Segmented, attempt, useErrorText } from '../../components/common';
import { computeDiff } from '../../lib/diff';

const TONE = { same: '', add: 'bg-hud-ok/15', del: 'bg-hud-danger/15', change: 'bg-hud-warn/15' };
const SIGN = { same: ' ', add: '+', del: '-' };

export default function TextDiff() {
  const { t } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [left, setLeft] = useState('');
  const [right, setRight] = useState('');
  const [view, setView] = useState<'split' | 'unified'>('split');
  const out = useMemo(() => (left || right ? attempt(() => computeDiff(left, right)) : null), [left, right]);
  const d = out?.value;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <Area label={t('diff.original')} value={left} onChange={setLeft} rows={8} />
        <Area label={t('diff.modified')} value={right} onChange={setRight} rows={8} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented label={t('diff.view')} value={view} onChange={setView} options={[{ value: 'split', label: t('diff.split') }, { value: 'unified', label: t('diff.unified') }]} />
        {d && <CopyButton text={d.unified.map((r) => SIGN[r.kind] + r.text).join('\n')} />}
      </div>
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      {d && d.unified.every((r) => r.kind === 'same') && <Note>{t('diff.identical')}</Note>}
      {d && view === 'unified' && (
        <pre className="overflow-auto rounded-md border border-hud-border bg-hud-bg/40 py-1 font-mono text-xs" data-testid="it-diff-unified">
          {d.unified.map((r, i) => <div key={i} className={`px-2 ${TONE[r.kind]}`}>{SIGN[r.kind]} {r.text}</div>)}
        </pre>
      )}
      {d && view === 'split' && (
        <div className="overflow-auto rounded-md border border-hud-border bg-hud-bg/40">
          <table className="w-full table-fixed border-collapse font-mono text-xs" data-testid="it-diff-split">
            <colgroup><col className="w-10" /><col /><col className="w-10" /><col /></colgroup>
            <tbody>
              {d.split.map((r, i) => (
                <tr key={i} className={TONE[r.kind]}>
                  <td className="select-none px-1 text-right align-top text-hud-muted">{r.leftNo}</td>
                  <td className="whitespace-pre-wrap break-all border-r border-hud-border px-2 align-top">{r.left}</td>
                  <td className="select-none px-1 text-right align-top text-hud-muted">{r.rightNo}</td>
                  <td className="whitespace-pre-wrap break-all px-2 align-top">{r.right}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
