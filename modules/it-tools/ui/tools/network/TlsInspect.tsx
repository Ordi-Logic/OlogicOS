import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useAuthRole } from '@ologicos/sdk';
import { ErrorBox, Field, Note, Rows, useErrorText } from '../../components/common';

interface Cert { subject: Record<string, string>; issuer: Record<string, string>; altNames: string; validFrom: string | null; validTo: string | null; serialNumber: string; fingerprint256: string }
interface Result { ip: string; protocol: string | null; cipher: string | null; authorized: boolean; authorizationError: string | null; chain: Cert[] }

const dn = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(', ') || '—';

export default function TlsInspect() {
  const { t, i18n } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const allowed = useAuthRole(['admin', 'operator']);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!allowed) return <Note>{t('workspace.restricted')}</Note>;

  const run = async () => {
    setBusy(true); setError(''); setResult(null);
    try {
      setResult(await apiFetch<Result>('/api/modules/it-tools/net/tls', { method: 'POST', json: { host: host.trim(), port: Number(port) } }));
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const date = (s: string | null) => (s ? new Date(s).toLocaleString(i18n.language) : '—');
  const daysLeft = (s: string | null) => (s ? Math.floor((Date.parse(s) - Date.now()) / 86_400_000) : null);
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <div className="grid max-w-2xl gap-3 sm:grid-cols-[1fr_7rem]">
        <Field label={t('net.host')}><input className={`${inputClass} font-mono`} value={host} spellCheck={false} placeholder="192.168.1.10" onChange={(e) => setHost(e.target.value)} /></Field>
        <Field label={t('net.port')}><input className={inputClass} type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} /></Field>
      </div>
      <div><Button type="submit" variant="primary" disabled={busy || !host.trim() || !port}>{t(busy ? 'common.loading' : 'tls.inspect')}</Button></div>
      <Note>{t('net.scope')}</Note>
      <ErrorBox>{error}</ErrorBox>
      {result && (
        <>
          <Rows rows={[
            [t('net.resolvedIp'), result.ip],
            [t('tls.protocol'), result.protocol ?? '—'],
            [t('tls.cipher'), result.cipher ?? '—'],
            [t('tls.trust'), result.authorized ? t('tls.trusted') : t('tls.untrusted', { reason: result.authorizationError ?? '—' })],
          ]} />
          {result.chain.map((c, i) => {
            const days = daysLeft(c.validTo);
            return (
              <section key={c.fingerprint256} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="hud-label">{i === 0 ? t('tls.leaf') : t('tls.chainItem', { n: i + 1 })}</h3>
                  {days !== null && <span className={`text-xs ${days < 0 ? 'text-hud-danger' : days < 30 ? 'text-hud-warn' : 'text-hud-ok'}`}>{days < 0 ? t('x509.expired') : t('x509.daysLeft', { count: days })}</span>}
                </div>
                <Rows rows={[
                  [t('x509.subject'), dn(c.subject)],
                  [t('x509.issuer'), dn(c.issuer)],
                  [t('x509.sans'), c.altNames || '—'],
                  [t('x509.notBefore'), date(c.validFrom)],
                  [t('x509.notAfter'), date(c.validTo)],
                  [t('x509.serial'), c.serialNumber],
                  [t('x509.fingerprint'), c.fingerprint256],
                ]} />
              </section>
            );
          })}
        </>
      )}
    </form>
  );
}
