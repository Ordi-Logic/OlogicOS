import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useAuthRole } from '@ologicos/sdk';
import { CopyButton, ErrorBox, Field, Note, useErrorText } from '../../components/common';

const COMMON = [22, 25, 53, 80, 443, 445, 3306, 3389, 5432, 8006, 8080, 8443];
const MAX = 10;
interface Result { ip: string; results: { port: number; state: 'open' | 'closed' | 'filtered'; latencyMs: number }[] }
const TONE = { open: 'text-hud-ok', closed: 'text-hud-muted', filtered: 'text-hud-warn' };

export default function TcpCheck() {
  const { t } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const allowed = useAuthRole(['admin', 'operator']);
  const [host, setHost] = useState('');
  const [ports, setPorts] = useState('22, 80, 443');
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!allowed) return <Note>{t('workspace.restricted')}</Note>;

  const list = [...new Set(ports.split(/[\s,;]+/).filter(Boolean).map(Number))];
  const valid = list.length > 0 && list.length <= MAX && list.every((p) => Number.isInteger(p) && p >= 1 && p <= 65535);
  const toggle = (p: number) => setPorts((list.includes(p) ? list.filter((x) => x !== p) : [...list, p]).join(', '));
  const run = async () => {
    setBusy(true); setError(''); setResult(null);
    try {
      setResult(await apiFetch<Result>('/api/modules/it-tools/net/tcp-check', { method: 'POST', json: { host: host.trim(), ports: list } }));
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <form className="flex max-w-2xl flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <Field label={t('net.host')}><input className={`${inputClass} font-mono`} value={host} spellCheck={false} placeholder="192.168.1.10" onChange={(e) => setHost(e.target.value)} /></Field>
      <Field label={t('tcp.ports', { max: MAX })}><input className={`${inputClass} font-mono`} value={ports} onChange={(e) => setPorts(e.target.value)} /></Field>
      <div role="group" aria-label={t('tcp.common')} className="flex flex-wrap gap-1">
        {COMMON.map((p) => <Button key={p} variant={list.includes(p) ? 'primary' : 'ghost'} aria-pressed={list.includes(p)} className="!px-2 !py-0.5 !text-xs" onClick={() => toggle(p)}>{p}</Button>)}
      </div>
      {ports.trim() && !valid && <ErrorBox>{t('errors.invalidPorts', { max: MAX })}</ErrorBox>}
      <div><Button type="submit" variant="primary" disabled={busy || !host.trim() || !valid}>{t(busy ? 'common.loading' : 'tcp.check')}</Button></div>
      <Note>{t('net.scope')}</Note>
      <ErrorBox>{error}</ErrorBox>
      {result && (
        <>
          <p className="text-xs text-hud-muted">{t('net.resolvedIp')} <code className="text-hud-text">{result.ip}</code></p>
          <table className="w-full rounded-md border border-hud-border bg-hud-bg/40 text-left text-xs" data-testid="it-tcp-results">
            <thead className="text-hud-muted"><tr>{['port', 'state', 'latency'].map((k) => <th key={k} scope="col" className="px-2 py-1 font-medium">{t(`tcp.${k}`)}</th>)}</tr></thead>
            <tbody>
              {result.results.map((r) => (
                <tr key={r.port} className="border-t border-hud-border">
                  <td className="px-2 py-1 font-mono">{r.port}</td>
                  <td className={`px-2 py-1 ${TONE[r.state]}`}>{t(`tcp.${r.state}`)}</td>
                  <td className="px-2 py-1 font-mono">{r.state === 'open' ? `${r.latencyMs} ms` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div><CopyButton text={result.results.map((r) => `${result.ip}:${r.port}\t${t(`tcp.${r.state}`)}`).join('\n')} /></div>
        </>
      )}
    </form>
  );
}
