import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { ErrorBox, Field, Rows, Segmented, attempt, useErrorText } from '../../components/common';
import { ZONE, formatInZone, toEpochMs, type TimeInput } from '../../lib/time';

const MODES: TimeInput[] = ['auto', 'seconds', 'millis', 'iso', 'local'];

export default function Timestamp() {
  const { t } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [mode, setMode] = useState<TimeInput>('auto');
  const [input, setInput] = useState('');
  const out = input.trim() ? attempt(() => toEpochMs(input, mode)) : null;
  const ms = out?.value;
  return (
    <div className="flex flex-col gap-3">
      <Segmented label={t('time.inputType')} value={mode} onChange={setMode} options={MODES.map((m) => ({ value: m, label: t(`time.${m}`, { zone: ZONE }) }))} />
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label={t('common.input')}><input className={`${inputClass} font-mono`} value={input} placeholder={t('time.placeholder')} onChange={(e) => setInput(e.target.value)} /></Field>
        </div>
        <Button onClick={() => { setMode('millis'); setInput(String(Date.now())); }}>{t('time.now')}</Button>
      </div>
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      {typeof ms === 'number' && (
        <Rows rows={[
          [t('time.epochSeconds'), String(Math.floor(ms / 1000))],
          [t('time.epochMillis'), String(ms)],
          [t('time.isoUtc'), new Date(ms).toISOString()],
          [t('time.localIn', { zone: ZONE }), formatInZone(ms)],
        ]} />
      )}
    </div>
  );
}
