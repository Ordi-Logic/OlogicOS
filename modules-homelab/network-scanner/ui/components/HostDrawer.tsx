import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, IconButton, inputClass } from '@ologicos/sdk';
import { base, displayName, errCode, safeUrl, type Change, type Host } from '../useScanner';
import { riskClass } from './PortBadge';

/** Tiroir de détail d'un hôte : bannières, description des ports, nom/notes, approbation. Texte non fiable rendu en texte brut. */
export default function HostDrawer({ host, canAct, onClose, onSaved }: { host: Host; canAct: boolean; onClose: () => void; onSaved: (h: Host) => void }) {
  const { t, i18n } = useTranslation('mod:network-scanner');
  const [label, setLabel] = useState(host.customLabel);
  const [notes, setNotes] = useState(host.notes);
  const [trusted, setTrusted] = useState(host.isTrusted);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [history, setHistory] = useState<Change[]>([]);
  const ref = useRef<HTMLElement>(null);
  const date = (v: string | null) => (v ? new Date(v).toLocaleString(i18n.language) : '—');

  useEffect(() => { setLabel(host.customLabel); setNotes(host.notes); setTrusted(host.isTrusted); }, [host.ip, host.instanceId, host.customLabel, host.notes, host.isTrusted]);
  useEffect(() => { setMsg(null); }, [host.ip, host.instanceId]); // le message de confirmation survit au rafraîchissement de l'hôte enregistré
  useEffect(() => {
    let live = true;
    apiFetch<{ changes: Change[] }>(`${base(host.instanceId)}/hosts/${host.ip}`).then((r) => { if (live) setHistory(r.changes); }).catch(() => undefined);
    return () => { live = false; };
  }, [host.instanceId, host.ip]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await apiFetch<{ host: Host }>(`${base(host.instanceId)}/hosts/${host.ip}`, { method: 'PATCH', json: { isTrusted: trusted, customLabel: label, notes } });
      onSaved({ ...r.host, instanceId: host.instanceId });
      setMsg({ ok: true, text: t('host.saved') });
    } catch (e) { setMsg({ ok: false, text: t(`errors.${errCode(e)}`, { defaultValue: t('errors.error') }) }); } finally { setBusy(false); }
  };

  return (
    <aside ref={ref} tabIndex={-1} role="dialog" aria-label={t('host.details', { ip: host.ip })} data-testid="host-drawer"
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col gap-3 overflow-auto border-l border-hud-border bg-hud-surface-strong backdrop-blur-md p-4 text-hud-text shadow-hud-glow">
      <div className="flex items-center justify-between">
        <h3 className="text-hud-primary">{host.ip}</h3>
        <IconButton icon="x" label={t('host.close')} onClick={onClose} />
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt className="text-hud-muted">{t('host.name')}</dt><dd className="break-all">{displayName(host) || '—'}</dd>
        <dt className="text-hud-muted">{t('host.mac')}</dt><dd className="break-all">{host.macAddress ? `${host.macAddress}${host.vendor ? ` (${host.vendor})` : ''}` : host.macReason ? <span title={t(`host.macReasonHint.${host.macReason}`)}>{t(`host.macReason.${host.macReason}`)}</span> : '—'}</dd>
        {host.dhcp && (
          <>
            <dt className="text-hud-muted">{t('host.dhcp')}</dt>
            <dd className="break-all" data-testid="drawer-dhcp">{[host.dhcp.name, host.dhcp.type && t(`host.dhcpType.${host.dhcp.type}`)].filter(Boolean).join(' · ') || '—'}</dd>
            {host.dhcp.port && <><dt className="text-hud-muted">{t('host.switchPort')}</dt><dd className="break-all">{[host.dhcp.device, host.dhcp.port].filter(Boolean).join(' · ')}</dd></>}
          </>
        )}
        <dt className="text-hud-muted">{t('host.latency')}</dt><dd>{host.latencyMs === null ? '—' : `${host.latencyMs} ms`}</dd>
        <dt className="text-hud-muted">{t('host.firstSeen')}</dt><dd>{date(host.firstSeenAt)}</dd>
        <dt className="text-hud-muted">{t('host.lastSeen')}</dt><dd>{date(host.lastSeenAt)}</dd>
      </dl>
      {canAct && (
        <div className="flex flex-col gap-2 border-t border-hud-border pt-3">
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('host.label')}</span>
            <input className={inputClass} value={label} maxLength={80} placeholder={t('host.labelPlaceholder')} onChange={(e) => setLabel(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('host.notes')}</span>
            <textarea className={inputClass} rows={3} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />{t('host.markTrusted')}</label>
          <div className="flex items-center gap-3">
            <Button variant="primary" disabled={busy} onClick={() => void save()}>{t('host.save')}</Button>
            {msg && <span role="status" className={`text-sm ${msg.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{msg.text}</span>}
          </div>
        </div>
      )}
      <h4 className="border-t border-hud-border pt-3 text-sm text-hud-primary">{t('host.ports')}</h4>
      {host.openPorts.length === 0 ? <p className="text-sm text-hud-muted">{t('host.noPorts')}</p> : (
        <ul className="flex flex-col gap-2">
          {host.openPorts.map((p) => {
            const url = safeUrl(p.webUrl);
            return (
              <li key={p.port} className="rounded border border-hud-border p-2 text-sm" data-testid="drawer-port">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="tabular-nums text-hud-primary">{p.port}/{p.protocol}</span>
                  <span>{p.detectedApp ?? p.serviceName}</span>
                  <span className={`rounded border px-1 text-xs ${riskClass[p.riskLevel]}`}>{t(`risk.${p.riskLevel}`)}</span>
                  <span className="text-xs text-hud-muted">{t(`category.${p.category}`, { defaultValue: p.category })}</span>
                </div>
                <p className="text-xs text-hud-muted">{t(`ports.${p.port}`, { defaultValue: '' })}</p>
                {p.banner && <p className="mt-1 text-xs text-hud-muted">{t('host.banner')} : <code className="break-all text-hud-text">{p.banner}</code></p>}
                {url && <a href={url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block break-all text-xs text-hud-primary underline">{url}</a>}
              </li>
            );
          })}
        </ul>
      )}
      {history.length > 0 && (
        <>
          <h4 className="border-t border-hud-border pt-3 text-sm text-hud-primary">{t('host.history')}</h4>
          <ul className="flex flex-col gap-1 text-xs text-hud-muted">
            {history.slice(0, 20).map((c, i) => <li key={`${c.at}-${i}`}>{date(c.at)} — {t(`changes.${c.type}`, { defaultValue: c.type })}{c.port ? ` :${c.port}` : ''}</li>)}
          </ul>
        </>
      )}
    </aside>
  );
}
