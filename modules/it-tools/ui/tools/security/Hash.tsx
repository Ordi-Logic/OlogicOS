import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Area, Note, Rows } from '../../components/common';
import { hashAll } from '../../lib/hash';

export default function Hash() {
  const { t } = useTranslation('mod:it-tools');
  const [input, setInput] = useState('');
  const hashes = useMemo(() => hashAll(input), [input]);
  return (
    <div className="flex flex-col gap-3">
      <Area label={t('hash.input')} value={input} onChange={setInput} rows={6} />
      <Rows rows={Object.entries(hashes)} />
      <Note>{t('hash.weak')}</Note>
    </div>
  );
}
