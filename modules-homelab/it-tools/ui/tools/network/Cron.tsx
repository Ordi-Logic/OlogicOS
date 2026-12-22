import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { ErrorBox, Field, Note, Output, attempt, useErrorText } from '../../components/common';
import { describeCron } from '../../lib/cron';
import { ZONE, formatInZone } from '../../lib/time';

const ZONES = [...new Set([ZONE, 'UTC', Intl.DateTimeFormat().resolvedOptions().timeZone])];

export default function Cron() {
  const { t, i18n } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [expr, setExpr] = useState('30 2 * * 1-5');
  const [zone, setZone] = useState(ZONE);
  const out = expr.trim() ? attempt(() => describeCron(expr, i18n.language, zone)) : null;
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <Field label={t('cron.expression')}><input className={`${inputClass} font-mono`} value={expr} spellCheck={false} onChange={(e) => setExpr(e.target.value)} /></Field>
        <Field label={t('cron.timezone')}>
          <select className={inputClass} value={zone} onChange={(e) => setZone(e.target.value)}>{ZONES.map((z) => <option key={z}>{z}</option>)}</select>
        </Field>
      </div>
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      {out?.value && (
        <>
          <Output label={t('cron.description')} value={out.value.description ?? t('cron.noDescription')} />
          {out.value.next.length
            ? <Output label={t('cron.next', { zone })} value={out.value.next.map((d) => formatInZone(d.getTime(), zone)).join('\n')} />
            : <Note>{t('cron.never')}</Note>}
        </>
      )}
    </div>
  );
}
