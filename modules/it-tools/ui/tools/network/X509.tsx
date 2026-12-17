import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Area, ErrorBox, Rows, attempt, useErrorText } from '../../components/common';
import { inspectCertificates } from '../../lib/x509';

export default function X509() {
  const { t, i18n } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [pem, setPem] = useState('');
  const out = useMemo(() => (pem.trim() ? attempt(() => inspectCertificates(pem)) : null), [pem]);
  return (
    <div className="flex flex-col gap-3">
      <Area label={t('x509.input')} value={pem} onChange={setPem} rows={8} placeholder="-----BEGIN CERTIFICATE-----" />
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      {out?.value?.map((c, i) => (
        <section key={`${c.fingerprint}-${i}`} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="hud-label">{t('x509.certificate', { n: i + 1 })}</h3>
            <span className={`text-xs ${c.daysLeft < 0 ? 'text-hud-danger' : c.daysLeft < 30 ? 'text-hud-warn' : 'text-hud-ok'}`}>
              {c.daysLeft < 0 ? t('x509.expired') : t('x509.daysLeft', { count: c.daysLeft })}
            </span>
          </div>
          <Rows rows={[
            [t('x509.cn'), c.cn ?? '—'],
            [t('x509.sans'), c.sans.join('\n') || '—'],
            [t('x509.subject'), c.subject],
            [t('x509.issuer'), c.issuer],
            [t('x509.notBefore'), c.notBefore.toLocaleString(i18n.language)],
            [t('x509.notAfter'), c.notAfter.toLocaleString(i18n.language)],
            [t('x509.serial'), c.serialNumber],
            [t('x509.fingerprint'), c.fingerprint],
          ]} />
        </section>
      ))}
    </div>
  );
}
