import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import { del, errText, guestUrl, post, put, useAction, base, type GuestConfig, type GuestSnap } from '../useProxmox';
import type { GuestRow } from '../tabs/Guests';
import ConfirmDialog from './ConfirmDialog';

/** Panneau latéral : configuration, snapshots et sauvegarde d'une VM / d'un conteneur. */
export default function GuestDrawer({ guest: g, canAct, onClose, onChanged }: { guest: GuestRow; canAct: boolean; onClose: () => void; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:proxmox-ve');
  const url = guestUrl(g.instanceId, g);
  const { run, busy, error } = useAction();
  const [cfg, setCfg] = useState<GuestConfig | null>(null);
  const [form, setForm] = useState({ cores: '', memory: '', swap: '', onboot: false, tags: '', description: '' });
  const [snaps, setSnaps] = useState<GuestSnap[]>([]);
  const [snapName, setSnapName] = useState(''); const [snapDesc, setSnapDesc] = useState('');
  const [stores, setStores] = useState<{ storage: string }[]>([]);
  const [bk, setBk] = useState({ storage: '', mode: 'snapshot', compress: 'zstd' });
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'rollback' | 'delete'; name: string } | null>(null);

  const load = useCallback(async () => {
    const [c, s, b] = await Promise.all([
      apiFetch<GuestConfig>(`${url}/config`).catch(() => null),
      apiFetch<{ snapshots: GuestSnap[] }>(`${url}/snapshots`).catch(() => ({ snapshots: [] })),
      apiFetch<{ storages: { storage: string }[] }>(`${base(g.instanceId)}/nodes/${encodeURIComponent(g.node)}/backup-storages`).catch(() => ({ storages: [] })),
    ]);
    if (c) { setCfg(c); setForm({ cores: String(c.cores ?? ''), memory: String(c.memory ?? ''), swap: String(c.swap ?? ''), onboot: c.onboot, tags: c.tags.join(';'), description: c.description }); }
    setSnaps(s.snapshots); setStores(b.storages); setBk((cur) => ({ ...cur, storage: cur.storage || b.storages[0]?.storage || '' }));
  }, [url, g.instanceId, g.node]);
  useEffect(() => { void load(); }, [load]);

  const done = (key: string) => { setNote(t(key)); onChanged(); void load(); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { cores: Number(form.cores), memory: Number(form.memory), onboot: form.onboot, tags: form.tags.split(/[;,\s]+/).filter(Boolean), description: form.description };
    if (g.type === 'lxc' && form.swap !== '') body.swap = Number(form.swap);
    if (await run(() => put(`${url}/config`, body))) done('drawer.saved');
  };
  const createSnap = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => post(`${url}/snapshots`, { name: snapName, ...(snapDesc ? { description: snapDesc } : {}) }))) { setSnapName(''); setSnapDesc(''); done('snapshot.started'); }
  };
  const doConfirm = async () => {
    if (!confirm) return;
    const ok = await run(() => (confirm.kind === 'rollback' ? post(`${url}/snapshots/${encodeURIComponent(confirm.name)}/rollback`) : del(`${url}/snapshots/${encodeURIComponent(confirm.name)}`)));
    setConfirm(null);
    if (ok) done(confirm.kind === 'rollback' ? 'snapshot.rollbackStarted' : 'snapshot.deleteStarted');
  };
  const runBackup = async () => { if (await run(() => post(`${url}/backup`, bk))) done('backup.started'); };

  const snapOk = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(snapName) && snapName !== 'current';
  const cfgOk = Number(form.cores) >= 1 && Number(form.memory) >= 16;
  const field = (label: string, el: React.ReactNode) => <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{label}</span>{el}</label>;

  return (
    <aside role="complementary" aria-label={g.name} className="fixed inset-y-0 right-0 z-40 flex w-full max-w-lg flex-col gap-3 overflow-auto border-l border-hud-border bg-hud-surface-strong backdrop-blur-md p-4 shadow-hud-glow" data-testid="proxmox-drawer">
      <div className="flex items-center justify-between gap-2">
        <h3 className="truncate text-hud-primary">{g.name} <span className="text-sm text-hud-muted">#{g.vmid} · {g.node}</span></h3>
        <Button onClick={onClose}>{t('close')}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{t('actionError', { code: errText(t, error) })}</p>}
      {note && <p role="status" className="text-sm text-hud-ok">{note}</p>}

      <HudPanel title={t('drawer.config')}>
        <form onSubmit={(e) => void save(e)} className="flex flex-col gap-2 p-3">
          <div className="grid grid-cols-2 gap-2">
            {field(t('drawer.cores'), <input className={inputClass} type="number" min={1} value={form.cores} onChange={(e) => setForm({ ...form, cores: e.target.value })} disabled={!canAct || !cfg} />)}
            {field(t('drawer.memory'), <input className={inputClass} type="number" min={16} value={form.memory} onChange={(e) => setForm({ ...form, memory: e.target.value })} disabled={!canAct || !cfg} />)}
            {g.type === 'lxc' && field(t('drawer.swap'), <input className={inputClass} type="number" min={0} value={form.swap} onChange={(e) => setForm({ ...form, swap: e.target.value })} disabled={!canAct || !cfg} />)}
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.onboot} onChange={(e) => setForm({ ...form, onboot: e.target.checked })} disabled={!canAct || !cfg} />{t('drawer.onboot')}</label>
          {field(t('drawer.tags'), <input className={inputClass} value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} disabled={!canAct || !cfg} />)}
          {field(t('drawer.description'), <textarea className={inputClass} rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} disabled={!canAct || !cfg} />)}
          <p className="text-xs text-hud-muted">{t('drawer.restartHint')}</p>
          <div className="flex justify-end"><Button type="submit" variant="primary" disabled={!canAct || busy || !cfg || !cfgOk}>{t('save')}</Button></div>
        </form>
      </HudPanel>

      <HudPanel title={t('snapshot.title')}>
        <div className="flex flex-col gap-2 p-3">
          <ul className="text-sm" data-testid="proxmox-snapshots">
            {snaps.length === 0 && <li className="text-hud-muted">{t('none')}</li>}
            {snaps.map((s) => (
              <li key={s.name} className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1 first:border-0">
                <span className="min-w-0 truncate">{s.name}<span className="ml-2 text-xs text-hud-muted">{s.createdAt ? new Date(s.createdAt).toLocaleString(i18n.language) : ''}</span></span>
                <span className="flex gap-1"><Button disabled={!canAct || busy} onClick={() => setConfirm({ kind: 'rollback', name: s.name })}>{t('snapshot.rollback')}</Button><Button disabled={!canAct || busy} onClick={() => setConfirm({ kind: 'delete', name: s.name })}>{t('snapshot.delete')}</Button></span>
              </li>))}
          </ul>
          <form onSubmit={(e) => void createSnap(e)} className="flex flex-wrap items-end gap-2">
            {field(t('snapshot.name'), <input className={inputClass} value={snapName} onChange={(e) => setSnapName(e.target.value)} aria-invalid={!!snapName && !snapOk} disabled={!canAct} />)}
            {field(t('snapshot.description'), <input className={inputClass} value={snapDesc} onChange={(e) => setSnapDesc(e.target.value)} disabled={!canAct} />)}
            <Button type="submit" variant="primary" disabled={!canAct || busy || !snapOk}>{t('snapshot.create')}</Button>
          </form>
          {!!snapName && !snapOk && <p className="text-xs text-hud-danger">{t('snapshot.nameHint')}</p>}
        </div>
      </HudPanel>

      <HudPanel title={t('backup.title')}>
        <div className="flex flex-wrap items-end gap-2 p-3">
          {field(t('backup.storage'), <select className={inputClass} value={bk.storage} onChange={(e) => setBk({ ...bk, storage: e.target.value })} disabled={!canAct}>{stores.length === 0 && <option value="">{t('backup.noStorage')}</option>}{stores.map((s) => <option key={s.storage}>{s.storage}</option>)}</select>)}
          {field(t('backup.mode'), <select className={inputClass} value={bk.mode} onChange={(e) => setBk({ ...bk, mode: e.target.value })} disabled={!canAct}>{['snapshot', 'suspend', 'stop'].map((m) => <option key={m} value={m}>{t(`backup.modes.${m}`)}</option>)}</select>)}
          {field(t('backup.compress'), <select className={inputClass} value={bk.compress} onChange={(e) => setBk({ ...bk, compress: e.target.value })} disabled={!canAct}>{['zstd', 'gzip', 'lzo', '0'].map((m) => <option key={m} value={m}>{m === '0' ? t('backup.none') : m}</option>)}</select>)}
          <Button variant="primary" disabled={!canAct || busy || !bk.storage} onClick={() => void runBackup()}>{t('backup.run')}</Button>
        </div>
      </HudPanel>

      {confirm && <ConfirmDialog title={t(`confirm.snap${confirm.kind}.title`)} warning={t(`confirm.snap${confirm.kind}.warning`, { name: confirm.name })} confirmLabel={t(`snapshot.${confirm.kind}`)} busy={busy} onConfirm={() => void doConfirm()} onCancel={() => setConfirm(null)} />}
    </aside>
  );
}
