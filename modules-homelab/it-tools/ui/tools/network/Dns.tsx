import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useAuthRole } from '@ologicos/sdk';
import { ErrorBox, Field, Note, Output, useErrorText } from '../../components/common';

const TYPES = ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'PTR', 'SRV'] as const;
type Rec = string | { priority: number; exchange: string } | { priority: number; weight: number; port: number; name: string };
interface Result { status: 'ok' | 'nodata' | 'nxdomain'; records: Rec[] }

const line = (r: Rec) => (typeof r === 'string' ? r : 'exchange' in r ? `${r.priority} ${r.exchange}` : `${r.priority} ${r.weight} ${r.port} ${r.name}`);

export default function Dns() {
  const { t } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const allowed = useAuthRole(['admin', 'operator']);
  const [name, setName] = useState('');
  const [type, setType] = useState<(typeof TYPES)[number]>('A');
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!allowed) return <Note>{t('workspace.restricted')}</Note>;

  const run = async () => {
    setBusy(true); setError(''); setResult(null);
    try {
      setResult(await apiFetch<Result>('/api/modules/it-tools/net/dns', { method: 'POST', json: { name: name.trim(), type } }));
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <form className="flex max-w-2xl flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <Field label={t('dns.name')}><input className={`${inputClass} font-mono`} value={name} spellCheck={false} placeholder={type === 'PTR' ? '192.168.1.10' : 'nas.home.arpa'} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('dns.type')}>
          <select className={inputClass} value={type} onChange={(e) => setType(e.target.value as typeof type)}>{TYPES.map((x) => <option key={x}>{x}</option>)}</select>
        </Field>
      </div>
      <div><Button type="submit" variant="primary" disabled={busy || !name.trim()}>{t(busy ? 'common.loading' : 'dns.resolve')}</Button></div>
      <Note>{t('dns.notice')}</Note>
      <ErrorBox>{error}</ErrorBox>
      {result && (result.records.length ? <Output label={t('dns.records')} value={result.records.map(line).join('\n')} /> : <Note>{t(`dns.${result.status === 'nxdomain' ? 'nxdomain' : 'nodata'}`)}</Note>)}
    </form>
  );
}
