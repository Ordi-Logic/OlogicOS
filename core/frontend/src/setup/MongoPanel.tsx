import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '../components/ui';
import { setupFetch, SetupError, type SetupStatus } from './api';

/** Panneau dépliable : tester/enregistrer une URI MongoDB personnalisée (authentification, port, cluster distant). */
/** Un refus de la route (garde, rate limit) n'est pas un échec MongoDB : la base n'a pas été contactée. */
function errorCode(e: unknown): string {
  if (!(e instanceof SetupError)) return 'UNKNOWN';
  if (e.status === 409) return 'ENV_OVERRIDE';
  if (e.status === 429) return 'RATE_LIMITED';
  if (e.code === 'setup_token_required') return 'TOKEN_REQUIRED';
  if (e.code === 'setup_locked') return 'SETUP_LOCKED';
  return e.code === 'INVALID' ? 'INVALID' : 'UNKNOWN';
}

export function MongoPanel({ status, onSaved }: { status: SetupStatus; onSaved: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(!status.mongoConnected);
  const [uri, setUri] = useState('');
  const [db, setDb] = useState('ologicos');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(save: boolean) {
    setBusy(true); setMsg(null);
    try {
      const r = await setupFetch<{ ok: boolean; code?: string; saved?: boolean }>('test-mongo', { json: { uri: uri.trim(), db: db.trim() || undefined, save } });
      if (!r.ok) setMsg({ ok: false, text: t(`wizard.mongo.codes.${r.code ?? 'UNKNOWN'}`) });
      else if (r.saved) { setMsg({ ok: true, text: t('wizard.mongo.saved') }); onSaved(); }
      else setMsg({ ok: true, text: t('wizard.mongo.ok') });
    } catch (e) {
      setMsg({ ok: false, text: t(`wizard.mongo.codes.${errorCode(e)}`) });
    } finally { setBusy(false); }
  }

  return (
    <section className="rounded-md border border-hud-border p-3" aria-label={t('wizard.mongo.heading')}>
      <div className="flex items-center justify-between gap-2">
        <span className="hud-label">{t('wizard.mongo.heading')}</span>
        <span className={`text-xs ${status.mongoConnected ? 'text-hud-ok' : 'text-hud-danger'}`} role="status">● {status.mongoConnected ? t('wizard.mongo.connected') : t('wizard.mongo.disconnected')}</span>
      </div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-2 text-xs text-hud-primary underline">{t('wizard.mongo.customize')}</button>
      {open && (
        <div className="mt-3 flex flex-col gap-2">
          {status.mongoEnvLocked && <p className="text-xs text-hud-warn">{t('wizard.mongo.envLocked')}</p>}
          <label className="flex flex-col gap-1"><span className="hud-label">{t('wizard.mongo.uri')}</span>
            <input className={inputClass} value={uri} onChange={(e) => setUri(e.target.value)} placeholder="mongodb://user:password@host:27017" autoComplete="off" spellCheck={false} /></label>
          <label className="flex flex-col gap-1"><span className="hud-label">{t('wizard.mongo.db')}</span>
            <input className={inputClass} value={db} onChange={(e) => setDb(e.target.value)} autoComplete="off" /></label>
          <div className="flex gap-2">
            <Button disabled={busy || !uri.trim()} onClick={() => void run(false)}>{t('wizard.mongo.test')}</Button>
            <Button variant="primary" disabled={busy || !uri.trim() || status.mongoEnvLocked} onClick={() => void run(true)}>{t('wizard.mongo.save')}</Button>
          </div>
          {msg && <p role="alert" className={`text-xs ${msg.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{msg.text}</p>}
        </div>
      )}
    </section>
  );
}
