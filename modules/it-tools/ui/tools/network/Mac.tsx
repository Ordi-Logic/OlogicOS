import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { ErrorBox, Field, Rows, attempt, useErrorText } from '../../components/common';
import { macFormats } from '../../lib/mac';

export default function Mac() {
  const { t } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [input, setInput] = useState('');
  const out = input.trim() ? attempt(() => macFormats(input)) : null;
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <Field label={t('mac.input')}><input className={`${inputClass} font-mono`} value={input} spellCheck={false} placeholder="AA:BB:CC:DD:EE:FF" onChange={(e) => setInput(e.target.value)} /></Field>
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      {out?.value && <Rows rows={(['colon', 'hyphen', 'cisco', 'bare'] as const).map((k) => [t(`mac.${k}`), out.value![k]])} />}
    </div>
  );
}
