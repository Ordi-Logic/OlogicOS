import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '../../components/ui';
import { parseOtpauth, type OtpauthFields } from './otpauth';
import { readQrImage } from './qr';

/** Remplit la clé TOTP depuis un lien `otpauth://` ou l'image (fichier, collage) d'un QR code. */
export function TotpImport({ onImport }: { onImport: (fields: OtpauthFields) => void }) {
  const { t } = useTranslation();
  const uid = useId();
  const [link, setLink] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; key: string } | null>(null);

  const apply = (text: string) => {
    const r = parseOtpauth(text);
    if (r.ok) { onImport(r.fields); setLink(''); }
    setStatus(r.ok ? { ok: true, key: 'imported' } : { ok: false, key: r.error });
  };
  const fromImage = async (file: Blob) => {
    try {
      const text = await readQrImage(file);
      if (text === null) setStatus({ ok: false, key: 'noQr' }); else apply(text);
    } catch { setStatus({ ok: false, key: 'noQr' }); }
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed border-hud-border p-2"
      onPaste={(e) => {
        const image = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
        if (image) { e.preventDefault(); void fromImage(image); }
      }}>
      <label className="hud-label" htmlFor={`${uid}-link`}>{t('vault.totp.link')}</label>
      <div className="flex gap-2">
        <input id={`${uid}-link`} className={inputClass} type="password" value={link} autoComplete="off" spellCheck={false} placeholder="otpauth://totp/…" onChange={(e) => setLink(e.target.value)} />
        <Button className="shrink-0" disabled={!link.trim()} onClick={() => apply(link)}>{t('vault.totp.import')}</Button>
      </div>
      <label className="hud-label" htmlFor={`${uid}-qr`}>{t('vault.totp.qr')}</label>
      <input id={`${uid}-qr`} className="text-xs" type="file" accept="image/*"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void fromImage(f); }} />
      <p className="text-xs text-hud-muted">{t('vault.totp.qrHint')}</p>
      {status && <p role={status.ok ? 'status' : 'alert'} className={`text-xs ${status.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{t(`vault.totp.${status.key}`)}</p>}
    </div>
  );
}
