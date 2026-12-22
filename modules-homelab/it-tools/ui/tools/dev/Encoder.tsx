import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Area, ErrorBox, Output, Segmented, attempt, useErrorText } from '../../components/common';
import * as C from '../../lib/codecs';

const CODECS = {
  base64: [C.base64Encode, C.base64Decode],
  url: [C.urlEncode, C.urlDecode],
  html: [C.htmlEncode, C.htmlDecode],
  hex: [C.hexEncode, C.hexDecode],
} as const;
type Kind = keyof typeof CODECS;

export default function Encoder() {
  const { t } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [kind, setKind] = useState<Kind>('base64');
  const [mode, setMode] = useState<'encode' | 'decode'>('encode');
  const [input, setInput] = useState('');
  const out = input ? attempt(() => CODECS[kind][mode === 'encode' ? 0 : 1](input)) : null;
  return (
    <div className="flex flex-col gap-3">
      <Segmented label={t('encoder.kind')} value={kind} onChange={setKind} options={(Object.keys(CODECS) as Kind[]).map((k) => ({ value: k, label: t(`encoder.${k}`) }))} />
      <Segmented label={t('encoder.mode')} value={mode} onChange={setMode} options={[{ value: 'encode', label: t('encoder.encode') }, { value: 'decode', label: t('encoder.decode') }]} />
      <Area label={t('common.input')} value={input} onChange={setInput} rows={7} />
      {out?.error != null ? <ErrorBox>{errorText(out.error)}</ErrorBox> : <Output label={t('common.output')} value={out?.value ?? ''} />}
    </div>
  );
}
