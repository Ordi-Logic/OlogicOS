import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, fmtUptime, post, useAction, type Ap, type Radio, type Snapshot } from '../useCme';

const CHANNELS: Record<'2.4' | '5', number[]> = {
  '2.4': Array.from({ length: 13 }, (_, i) => i + 1),
  '5': [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165],
};
const LEVELS = [1, 2, 3, 4, 5, 6, 7, 8];
const SELECT = 'w-full rounded-md border border-hud-border bg-hud-surface px-2 py-1 text-sm text-hud-text';

function RadioLine({ r }: { r: Radio }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const label = r.band === '2.4' ? t('ap.radio24') : r.slot === 1 ? t('ap.radio5') : t('ap.radio5b', { slot: r.slot });
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 text-xs" data-testid={`cme-radio-${r.slot}`}>
      <span className="text-hud-muted">{label}</span>
      <span className="tabular-nums">
        {r.channel === null ? '—' : t('ap.channel', { channel: r.channel })}{r.channelAuto ? ` (${t('ap.auto')})` : ''}
        {' · '}{r.txDbm === null ? (r.txLevel === null ? '—' : t('ap.txLevel', { level: r.txLevel })) : t('ap.tx', { dbm: r.txDbm })}
      </span>
    </li>
  );
}

function RadioDialog({ instanceId, ap, onClose, onChanged }: { instanceId: string; ap: Ap; onClose: () => void; onChanged: () => void }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const act = useAction();
  const [slot, setSlot] = useState(ap.radios[0]?.slot ?? 1);
  const [tx, setTx] = useState('');
  const [ch, setCh] = useState('');
  const radio = ap.radios.find((r) => r.slot === slot);
  const band = radio?.band ?? (slot === 0 ? '2.4' : '5');
  const body = { slot, ...(tx ? { txPowerLevel: tx === 'auto' ? 'auto' : Number(tx) } : {}), ...(ch ? { channel: ch === 'auto' ? 'auto' : Number(ch) } : {}) };
  return (
    <ConfirmDialog title={`${t('ap.radio.title')} — ${ap.name}`} warning={t('ap.radio.warn')} confirmLabel={t('ap.radio.apply')} busy={act.busy} disabled={!tx && !ch} error={errText(t, act.error)} onCancel={onClose}
      onConfirm={() => void act.run(() => post(`${base(instanceId)}/aps/${encodeURIComponent(ap.name)}/radio`, body)).then((r) => { if (r) { onChanged(); onClose(); } })}>
      <div className="mb-3 flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('ap.radio.slot')}</span>
          <select className={SELECT} data-testid="cme-radio-slot" value={slot} onChange={(e) => { setSlot(Number(e.target.value)); setCh(''); }}>
            {ap.radios.map((r) => <option key={r.slot} value={r.slot}>{r.band === '2.4' ? t('ap.radio24') : r.slot === 1 ? t('ap.radio5') : t('ap.radio5b', { slot: r.slot })}</option>)}
          </select></label>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('ap.radio.txPower')}</span>
          <select className={SELECT} data-testid="cme-radio-tx" value={tx} onChange={(e) => setTx(e.target.value)}>
            <option value="">{t('none')}</option><option value="auto">{t('ap.radio.auto')}</option>{LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
          </select></label>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('ap.radio.channel')}</span>
          <select className={SELECT} data-testid="cme-radio-channel" value={ch} onChange={(e) => setCh(e.target.value)}>
            <option value="">{t('none')}</option><option value="auto">{t('ap.radio.auto')}</option>{CHANNELS[band === '2.4' ? '2.4' : '5'].map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
      </div>
    </ConfirmDialog>
  );
}

function ApCard({ instanceId, ap, canAct, onChanged }: { instanceId: string; ap: Ap; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const [confirm, setConfirm] = useState<'reboot' | 'radio' | null>(null);
  const [masterOk, setMasterOk] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const led = useAction(); const reboot = useAction();
  const m = ap.modelInfo;
  const down = ap.status === 'Disjoined';
  const url = `${base(instanceId)}/aps/${encodeURIComponent(ap.name)}`;
  const isMaster = ap.role === 'Master';
  const caps = m ? [m.standard, `${t('ap.caps.mimo')} ${m.mimo}`, ...(m.mu_mimo ? [t('ap.caps.mumimo')] : []), ...(m.fra ? [t('ap.caps.fra')] : []), `${t('ap.caps.poe')} ${m.poe}`] : [];
  return (
    <article className={`flex flex-col gap-3 rounded-lg border p-3 ${down ? 'border-hud-danger' : isMaster ? 'border-hud-accent shadow-hud-glow' : 'border-hud-border'}`} data-testid="cme-ap-card" data-ap={ap.name} data-status={ap.status}>
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="text-hud-primary">{ap.name}</h3>
        {isMaster && <span className="rounded border border-hud-accent px-1.5 py-0.5 text-xs font-semibold text-hud-primary" data-testid="cme-master-badge">{t('role.Master')}</span>}
        {ap.role === 'Subordinate' && <span className="text-xs text-hud-muted">{t('role.Subordinate')}</span>}
        <span className={`ml-auto text-xs ${down ? 'text-hud-danger' : ap.status === 'Downloading' ? 'text-hud-warn' : 'text-hud-ok'}`} data-testid="cme-ap-status">{t(`apStatus.${ap.status}`)}</span>
      </header>
      <p className="text-sm" data-testid="cme-ap-model">{m ? m.label : ap.model ?? '—'} <span className="text-xs text-hud-muted">{ap.model ?? ''}</span></p>
      {m ? <p className="flex flex-wrap gap-1 text-xs text-hud-muted" data-testid="cme-ap-caps">{caps.map((c) => <span key={c} className="rounded border border-hud-border px-1.5 py-0.5">{c}</span>)}</p>
        : ap.model ? <p className="text-xs text-hud-muted">{t('ap.caps.unknownModel')}</p> : null}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-hud-muted">{t('ap.ip')}</dt><dd className="tabular-nums">{ap.ip ?? '—'}</dd>
        <dt className="text-hud-muted">{t('ap.mac')}</dt><dd className="tabular-nums">{ap.mac ?? '—'}</dd>
        <dt className="text-hud-muted">{t('ap.uptime')}</dt><dd>{fmtUptime(ap.uptimeSec, t)}</dd>
        <dt className="text-hud-muted">{t('ap.clients')}</dt><dd className="tabular-nums" data-testid="cme-ap-clients">{ap.clients}</dd>
      </dl>
      {ap.radios.length ? <ul className="flex flex-col gap-1 border-t border-hud-border/50 pt-2">{ap.radios.map((r) => <RadioLine key={r.slot} r={r} />)}</ul> : <p className="text-xs text-hud-muted">{t('ap.radioNone')}</p>}
      {canAct && !down && (
        <div className="mt-auto flex flex-wrap gap-2">
          <Button data-testid="cme-ap-led" disabled={led.busy} onClick={() => void led.run(() => post(`${url}/led`)).then((r) => { if (r) setNote(t('ap.ledDone', { name: ap.name })); })}>{t('ap.flashLed')}</Button>
          {ap.radios.length > 0 && <Button data-testid="cme-ap-radio" onClick={() => setConfirm('radio')}>{t('ap.radio.title')}</Button>}
          <Button data-testid="cme-ap-reboot" onClick={() => { setMasterOk(false); setConfirm('reboot'); }}>{t('ap.reboot')}</Button>
        </div>)}
      {note && <p role="status" className="text-xs text-hud-ok">{note}</p>}
      {led.error && <p role="alert" className="text-xs text-hud-danger">{errText(t, led.error)}</p>}
      {confirm === 'reboot' && (
        <ConfirmDialog title={t('ap.rebootTitle', { name: ap.name })} warning={isMaster ? t('ap.rebootMasterWarn') : t('ap.rebootWarn')} confirmLabel={t('ap.reboot')} busy={reboot.busy} disabled={isMaster && !masterOk}
          error={errText(t, reboot.error)} onCancel={() => setConfirm(null)}
          onConfirm={() => void reboot.run(() => post(`${url}/reboot`, isMaster ? { confirmMaster: true } : {})).then((r) => { if (r) { setConfirm(null); setNote(t('ap.rebootDone', { name: ap.name })); onChanged(); } })}>
          {isMaster && <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" data-testid="cme-master-ack" checked={masterOk} onChange={(e) => setMasterOk(e.target.checked)} />{t('ap.rebootMasterConfirm')}</label>}
        </ConfirmDialog>)}
      {confirm === 'radio' && <RadioDialog instanceId={instanceId} ap={ap} onClose={() => setConfirm(null)} onChanged={onChanged} />}
    </article>
  );
}

/** Flotte d'APs : une carte par borne (badge MASTER, modèle du registre, radios, actions rapides). */
export default function ApFleet({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const aps = [...snapshot.aps].sort((a, b) => Number(b.role === 'Master') - Number(a.role === 'Master') || a.name.localeCompare(b.name));
  if (!aps.length) return <p className="text-sm text-hud-muted">{t('ap.noAps')}</p>;
  return <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(18rem,1fr))]" data-testid="cme-ap-fleet">{aps.map((a) => <ApCard key={a.name} instanceId={instanceId} ap={a} canAct={canAct} onChanged={onChanged} />)}</div>;
}
