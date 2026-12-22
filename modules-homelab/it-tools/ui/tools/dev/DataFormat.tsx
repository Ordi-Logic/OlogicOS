import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { Area, ErrorBox, Field, Output, Segmented, attempt, useErrorText } from '../../components/common';
import { FORMATS, parseData, serializeData, type Format } from '../../lib/dataformat';

export default function DataFormat() {
  const { t } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [from, setFrom] = useState<Format>('json');
  const [to, setTo] = useState<Format>('yaml');
  const [indent, setIndent] = useState(2);
  const [input, setInput] = useState('');
  const out = input.trim() ? attempt(() => serializeData(parseData(input, from), to, indent)) : null;
  const options = FORMATS.map((f) => ({ value: f, label: f.toUpperCase() }));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-4">
        <Field label={t('data.from')}><Segmented label={t('data.from')} value={from} options={options} onChange={setFrom} /></Field>
        <Field label={t('data.to')}><Segmented label={t('data.to')} value={to} options={options} onChange={setTo} /></Field>
        <Field label={t('data.indent')}>
          <select className={inputClass} value={indent} onChange={(e) => setIndent(Number(e.target.value))}>
            <option value={0}>{t('data.minified')}</option>
            {[2, 4].map((n) => <option key={n} value={n}>{t('data.spaces', { count: n })}</option>)}
          </select>
        </Field>
      </div>
      <Area label={t('common.input')} value={input} onChange={setInput} rows={10} />
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      {out && out.error == null && <><p className="text-xs text-hud-ok" role="status">{t('data.valid', { format: from.toUpperCase() })}</p><Output label={t('common.output')} value={out.value!} /></>}
    </div>
  );
}
