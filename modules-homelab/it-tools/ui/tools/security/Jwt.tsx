import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Area, ErrorBox, Note, Output, attempt, useErrorText } from '../../components/common';
import { decodeJwt } from '../../lib/jwt';

const TONE = { past: 'text-hud-muted', valid: 'text-hud-ok', expired: 'text-hud-danger', notYet: 'text-hud-warn', future: 'text-hud-warn' };

export default function Jwt() {
  const { t, i18n } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [token, setToken] = useState('');
  const out = token.trim() ? attempt(() => decodeJwt(token)) : null;
  return (
    <div className="flex flex-col gap-3">
      <Area label={t('jwt.token')} value={token} onChange={setToken} rows={5} placeholder="eyJhbGciOi…" />
      <Note>{t('jwt.notVerified')}</Note>
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      {out?.value && (
        <>
          {out.value.claims.length > 0 && (
            <ul className="flex flex-col gap-1 text-xs" data-testid="it-jwt-claims">
              {out.value.claims.map((c) => (
                <li key={c.name}>
                  <code className="text-hud-primary">{c.name}</code> · {c.date.toLocaleString(i18n.language)} · <span className={TONE[c.state]}>{t(`jwt.${c.name}_${c.state}`)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            <Output label={t('jwt.header')} value={JSON.stringify(out.value.header, null, 2)} />
            <Output label={t('jwt.payload')} value={JSON.stringify(out.value.payload, null, 2)} />
          </div>
        </>
      )}
    </div>
  );
}
