import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass, Meter } from '@ologicos/sdk';
import { errText, fmtBytes, fmtUptime, guestText, guestUrl, post, useAction, type Guest, type View } from '../useProxmox';
import ConfirmDialog from '../components/ConfirmDialog';

export type GuestRow = View['guests'][number];
type Act = 'start' | 'shutdown' | 'reboot' | 'stop';
const NEEDS_CONFIRM: Act[] = ['stop', 'reboot', 'shutdown'];

export default function Guests({ view, multi, canAct, onOpen, onChanged }: { view: View; multi: boolean; canAct: boolean; onOpen: (g: GuestRow) => void; onChanged: () => void }) {
  const { t } = useTranslation('mod:proxmox-ve');
  const [q, setQ] = useState(''); const [node, setNode] = useState(''); const [status, setStatus] = useState(''); const [tag, setTag] = useState('');
  const [confirm, setConfirm] = useState<{ g: GuestRow; a: Act } | null>(null);
  const { run, busy, error } = useAction();

  const tags = useMemo(() => [...new Set(view.guests.flatMap((g) => g.tags))].sort(), [view.guests]);
  const nodes = useMemo(() => [...new Set(view.nodes.map((n) => n.name))].sort(), [view.nodes]);
  const rows = view.guests.filter((g) => !g.template
    && (!node || g.node === node) && (!status || g.status === status) && (!tag || g.tags.includes(tag))
    && (!q || `${g.name} ${g.vmid}`.toLowerCase().includes(q.toLowerCase())));

  const exec = async (g: GuestRow, a: Act) => {
    await run(() => post(`${guestUrl(g.instanceId, g as Pick<Guest, 'node' | 'type' | 'vmid'>)}/status/${a}`));
    setConfirm(null); onChanged();
  };
  const click = (g: GuestRow, a: Act) => (NEEDS_CONFIRM.includes(a) ? setConfirm({ g, a }) : void exec(g, a));
  const btn = (g: GuestRow, a: Act, show: boolean) => show && <Button key={a} disabled={!canAct || busy || !!g.lock} onClick={() => click(g, a)}>{t(`actions.${a}`)}</Button>;

  return (
    <HudPanel title={t('guest.title', { count: rows.length })}>
      <div className="flex flex-wrap gap-2 p-3">
        <input className={`${inputClass} w-48`} placeholder={t('guest.search')} aria-label={t('guest.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <select className={inputClass} aria-label={t('guest.node')} value={node} onChange={(e) => setNode(e.target.value)}><option value="">{t('guest.allNodes')}</option>{nodes.map((n) => <option key={n}>{n}</option>)}</select>
        <select className={inputClass} aria-label={t('guest.status')} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('guest.allStatus')}</option>{['running', 'stopped', 'paused'].map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}</select>
        <select className={inputClass} aria-label={t('guest.tag')} value={tag} onChange={(e) => setTag(e.target.value)}><option value="">{t('guest.allTags')}</option>{tags.map((x) => <option key={x}>{x}</option>)}</select>
      </div>
      {error && <p role="alert" className="px-3 pb-2 text-sm text-hud-danger">{t('actionError', { code: errText(t, error) })}</p>}
      <div className="overflow-auto">
        <table className="w-full text-left text-sm" data-testid="proxmox-guest-table">
          <thead className="hud-label"><tr><th className="p-2">{t('guest.vmid')}</th><th className="p-2">{t('guest.name')}</th><th className="p-2">{t('guest.status')}</th><th className="w-36 p-2">{t('stats.cpu')}</th><th className="w-44 p-2">{t('stats.mem')}</th><th className="p-2">{t('stats.uptime')}</th><th className="p-2">{t('guest.actions')}</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="p-3 text-hud-muted">{t('none')}</td></tr>}
            {rows.map((g) => (
              <tr key={`${g.instanceId}/${g.id}`} className="border-t border-hud-border/50" data-testid="proxmox-guest-row">
                <td className="p-2 tabular-nums text-hud-muted">{g.vmid}</td>
                <td className="p-2"><button type="button" className="text-left hover:text-hud-primary" onClick={() => onOpen(g)}>{g.name}</button>
                  <p className="text-xs text-hud-muted">{multi ? `${g.instanceName} · ` : ''}{g.node} · {g.type === 'qemu' ? t('guest.vm') : t('guest.lxc')}{g.tags.length ? ` · ${g.tags.join(', ')}` : ''}</p></td>
                <td className={`p-2 ${guestText[g.status]}`}>{t(`status.${g.status}`)}{g.lock ? ` (${g.lock})` : ''}</td>
                <td className="p-2">{g.status === 'running' ? <Meter value={g.cpuPct} label={t('stats.cpu')} /> : '—'}</td>
                <td className="p-2">{g.status === 'running' ? <Meter value={g.memPct} label={t('stats.mem')} display={fmtBytes(g.memB, t)} /> : fmtBytes(g.maxMemB, t)}</td>
                <td className="p-2 text-hud-muted">{g.status === 'running' ? fmtUptime(g.uptimeSec, t) : '—'}</td>
                <td className="flex flex-wrap gap-1 p-2">
                  {btn(g, 'start', g.status === 'stopped')}{btn(g, 'shutdown', g.status === 'running')}{btn(g, 'reboot', g.status === 'running')}{btn(g, 'stop', g.status !== 'stopped')}
                </td>
              </tr>))}
          </tbody>
        </table>
      </div>
      {confirm && <ConfirmDialog title={t(`confirm.${confirm.a}.title`)} warning={t(`confirm.${confirm.a}.warning`, { name: confirm.g.name, vmid: confirm.g.vmid })} confirmLabel={t(`actions.${confirm.a}`)} busy={busy} onConfirm={() => void exec(confirm.g, confirm.a)} onCancel={() => setConfirm(null)} />}
    </HudPanel>
  );
}
