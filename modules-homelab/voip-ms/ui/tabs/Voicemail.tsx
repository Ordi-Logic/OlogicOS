import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass } from '@ologicos/sdk';
import { base, errText, fmtPhone } from '../useVoipms';

interface Box { mailbox: string; name: string }
interface Msg { num: number; folder: string; callerid: string; date: string; duration: string; urgent: boolean }

/** Lecture audio : la route renvoie du base64 (le JWT est en mémoire) ; le Blob est lu via une URL objet (CSP `media-src blob:`). */
export default function Voicemail({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:voip-ms');
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [box, setBox] = useState('');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const url = useRef<string | null>(null);
  const setAudio = (u: string | null) => { if (url.current) URL.revokeObjectURL(url.current); url.current = u; setSrc(u); };
  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);

  useEffect(() => {
    apiFetch<{ voicemails: Box[] }>(`${base(instanceId)}/voicemails`).then((r) => { setBoxes(r.voicemails); setBox(r.voicemails[0]?.mailbox ?? ''); setError(null); }, (e: { message?: string }) => setError(e.message ?? 'error'));
  }, [instanceId]);
  useEffect(() => {
    setAudio(null);
    if (!box) { setMsgs([]); return; }
    apiFetch<{ messages: Msg[] }>(`${base(instanceId)}/voicemails/${box}/messages`).then((r) => setMsgs(r.messages), (e: { message?: string }) => setError(e.message ?? 'error'));
  }, [instanceId, box]);

  const play = async (m: Msg) => {
    setBusy(true); setError(null);
    try {
      const r = await apiFetch<{ mime: string; base64: string }>(`${base(instanceId)}/voicemails/${box}/messages/${m.num}/file?folder=${encodeURIComponent(m.folder)}`);
      const bytes = Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0));
      setAudio(URL.createObjectURL(new Blob([bytes], { type: r.mime })));
    } catch (e) { setError((e as { message?: string }).message ?? 'error'); } finally { setBusy(false); }
  };

  return (
    <div data-testid="voipms-voicemail" className="flex flex-col gap-2">
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {boxes.length === 0 ? <p className="text-sm text-hud-muted">{t('voicemail.empty')}</p> : (
        <>
          <label className="flex items-center gap-2 text-sm"><span className="hud-label">{t('voicemail.mailbox')}</span>
            <select className={`${inputClass} max-w-xs`} value={box} onChange={(e) => setBox(e.target.value)}>{boxes.map((b) => <option key={b.mailbox} value={b.mailbox}>{b.mailbox}{b.name ? ` · ${b.name}` : ''}</option>)}</select>
          </label>
          {msgs.length === 0 ? <p className="text-sm text-hud-muted">{t('voicemail.noMessages')}</p> : (
            <ul>{msgs.map((m) => (
              <li key={`${m.folder}-${m.num}`} className="flex items-center gap-3 border-t border-hud-border/50 py-1.5 text-sm">
                <span className={m.urgent ? 'text-hud-danger' : 'text-hud-primary'}>{fmtPhone(m.callerid.replace(/\D/g, '').slice(-10)) || '—'}</span>
                <span className="text-hud-muted">{m.date}</span><span className="tabular-nums text-hud-muted">{m.duration}</span>
                <Button className="ml-auto" disabled={busy} onClick={() => void play(m)}>{t('voicemail.play')}</Button>
              </li>))}
            </ul>
          )}
          {src && <audio controls autoPlay src={src} aria-label={t('voicemail.player')} className="w-full" />}
        </>
      )}
    </div>
  );
}
