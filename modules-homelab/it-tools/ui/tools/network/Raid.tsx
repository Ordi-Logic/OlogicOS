import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { ErrorBox, Field, Note, Rows, attempt, useErrorText } from '../../components/common';
import { LEVELS, raid, type Level } from '../../lib/raid';

export default function Raid() {
  const { t, i18n } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [level, setLevel] = useState<Level>('raidz2');
  const [disks, setDisks] = useState('6');
  const [size, setSize] = useState('4');
  const out = attempt(() => raid(level, Number(disks), Number(size.replace(',', '.'))));
  const tb = (v: number) => `${v.toLocaleString(i18n.language, { maximumFractionDigits: 2 })} ${t('raid.unit')}`;
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('raid.level')}>
          <select className={inputClass} value={level} onChange={(e) => setLevel(e.target.value as Level)}>{LEVELS.map((l) => <option key={l} value={l}>{t(`raid.${l}`)}</option>)}</select>
        </Field>
        <Field label={t('raid.disks')}><input className={inputClass} type="number" min={1} max={1024} value={disks} onChange={(e) => setDisks(e.target.value)} /></Field>
        <Field label={t('raid.size')}><input className={inputClass} inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} /></Field>
      </div>
      {out.error != null ? <ErrorBox>{errorText(out.error)}</ErrorBox> : (
        <Rows rows={[
          [t('raid.raw'), tb(out.value!.raw)],
          [t('raid.usable'), `${tb(out.value!.usable)} (${Math.round(out.value!.efficiency)} %)`],
          [t('raid.redundancy'), tb(out.value!.redundancy)],
          [t('raid.tolerance'), t('raid.failures', { count: out.value!.tolerance })],
        ]} />
      )}
      {level === 'raid10' && <Note>{t('raid.raid10Note')}</Note>}
      {level.startsWith('raidz') && <Note>{t('raid.zfsNote')}</Note>}
    </div>
  );
}
