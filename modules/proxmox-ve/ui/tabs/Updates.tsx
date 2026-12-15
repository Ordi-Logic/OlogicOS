import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, HudPanel, useAuthRole } from '@ologicos/sdk';
import { base, del, errText, post, useAction, type View } from '../useProxmox';
import ConfirmDialog from '../components/ConfirmDialog';

interface Pkg { name: string; current: string | null; candidate: string | null; origin: string | null; title: string | null; kernel: boolean }
interface NodeUpdates { checkedAt: string | null; error: string | null; packages: Pkg[] }
interface Data { sshConfigured: boolean; nodes: Record<string, NodeUpdates> }
interface Install { state: 'idle' | 'running' | 'success' | 'failed' | 'interrupted'; exitCode: number | null; log: string }

const POLL_MS = 4000;
const nodeUrl = (id: string, node: string) => `${base(id)}/nodes/${encodeURIComponent(node)}`;
const stateText: Record<Install['state'], string> = { idle: 'text-hud-muted', running: 'text-hud-warn', success: 'text-hud-ok', failed: 'text-hud-danger', interrupted: 'text-hud-danger' };

function NodeCard({ row, data, multi, canAct, reload }: { row: View['nodes'][number]; data: Data | undefined; multi: boolean; canAct: boolean; reload: () => Promise<void> }) {
  const { t, i18n } = useTranslation('mod:proxmox-ve');
  const isAdmin = useAuthRole(['admin']);
  const url = nodeUrl(row.instanceId, row.name);
  const { run, busy, error } = useAction();
  const [install, setInstall] = useState<Install | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [log, setLog] = useState<{ name: string; text: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const ssh = !!data?.sshConfigured;
  const info = data?.nodes[row.name];
  const packages = info?.packages ?? [];
  const running = install?.state === 'running';

  const loadStatus = useCallback(async () => {
    try { setInstall(await apiFetch<Install>(`${url}/updates/install`)); setStatusError(null); }
    catch (e) { setStatusError(e instanceof ApiError ? e.message : 'error'); }
  }, [url]);
  useEffect(() => { if (canAct && ssh) void loadStatus(); }, [canAct, ssh, loadStatus]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void loadStatus(), POLL_MS);
    return () => { clearInterval(timer); void reload(); };
  }, [running, loadStatus, reload]);

  const refresh = async () => {
    setNote(null);
    const r = await run(() => post<{ pending: boolean; refreshFailed: boolean }>(`${url}/updates/refresh`));
    if (r?.pending) setNote(t('updates.refreshPending')); else if (r?.refreshFailed) setNote(t('updates.refreshFailed'));
    await reload();
  };
  const start = async () => {
    setNote(null);
    const r = await run(() => post(`${url}/updates/install`));
    setConfirm(false);
    if (r) { setStatusError(null); setInstall({ state: 'running', exitCode: null, log: '' }); }
  };
  const forgetKey = async () => {
    if (await run(() => del(`${url}/ssh-host-key`))) { setStatusError(null); setNote(t('updates.hostKeyForgotten')); }
  };
  const changelog = async (name: string) => {
    const r = await run(() => apiFetch<{ name: string; text: string }>(`${url}/updates/changelog?name=${encodeURIComponent(name)}`));
    if (r) setLog(r);
  };

  const code = error ?? statusError;
  return (
    <HudPanel className="max-h-[max(22rem,100cqh)] [&>div]:flex [&>div]:flex-col" title={<>{multi ? `${row.instanceName} · ` : ''}{row.name}</>} actions={canAct && (
      <span className="flex gap-1">
        <Button disabled={busy || running || row.status !== 'online'} onClick={() => void refresh()}>{t('updates.refresh')}</Button>
        <Button variant="primary" disabled={busy || running || !ssh || !packages.length || row.status !== 'online'} onClick={() => setConfirm(true)}>{t('updates.install')}</Button>
      </span>)}>
      <div className="flex min-h-0 flex-initial flex-col gap-2 p-3 text-sm [&>*]:shrink-0" data-testid="proxmox-updates-node">
        <p className="text-xs text-hud-muted">
          {info?.checkedAt ? <><span className={packages.length ? 'text-hud-warn' : 'text-hud-ok'}>{packages.length ? t('updates.count', { count: packages.length }) : t('updates.upToDate')}</span> · {t('updates.checkedAt', { time: new Date(info.checkedAt).toLocaleString(i18n.language) })}</> : t('updates.neverChecked')}
        </p>
        {info?.error && <p role="alert" className="text-hud-danger">{info.error === 'FORBIDDEN' ? t('updates.forbidden') : errText(t, info.error)}</p>}
        {code && <p role="alert" className="text-hud-danger">{t('actionError', { code: errText(t, code) })}</p>}
        {code === 'HOST_KEY' && isAdmin && <div><Button disabled={busy} onClick={() => void forgetKey()}>{t('updates.forgetHostKey')}</Button></div>}
        {note && <p role="status" className="text-hud-muted">{note}</p>}
        {canAct && data && !ssh && <p className="text-xs text-hud-muted">{t('updates.sshRequired')}</p>}
        {packages.some((p) => p.kernel) && <p className="text-xs text-hud-warn">{t('updates.kernelWarning')}</p>}
        {packages.length > 0 && (
          <div className="min-h-40 !shrink overflow-auto" data-testid="proxmox-updates-list">
            <table className="w-full text-left text-sm">
              <thead className="hud-label"><tr><th className="p-1.5">{t('updates.package')}</th><th className="p-1.5">{t('updates.current')}</th><th className="p-1.5">{t('updates.candidate')}</th><th className="p-1.5"><span className="sr-only">{t('updates.changelog')}</span></th></tr></thead>
              <tbody>
                {packages.map((p) => (
                  <tr key={p.name} className="border-t border-hud-border/50">
                    <td className="p-1.5">{p.name}{p.title && <p className="text-xs text-hud-muted">{p.title}</p>}</td>
                    <td className="p-1.5 text-hud-muted">{p.current ?? t('updates.newPackage')}</td>
                    <td className="p-1.5">{p.candidate ?? '—'}</td>
                    <td className="p-1.5 text-right"><button type="button" className="text-xs text-hud-muted hover:text-hud-primary" disabled={busy} onClick={() => void changelog(p.name)}>{t('updates.changelog')}</button></td>
                  </tr>))}
              </tbody>
            </table>
          </div>)}
        {log && (
          <div>
            <div className="flex items-center justify-between"><span className="hud-label">{t('updates.changelog')} · {log.name}</span><button type="button" className="text-xs text-hud-muted hover:text-hud-primary" onClick={() => setLog(null)}>{t('close')}</button></div>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap text-xs">{log.text}</pre>
          </div>)}
        {install && install.state !== 'idle' && (
          <div data-testid="proxmox-install">
            <p className={stateText[install.state]}>{t(`updates.state.${install.state}`, { code: install.exitCode ?? '—' })}</p>
            {install.log && <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap text-xs">{install.log}</pre>}
          </div>)}
      </div>
      {confirm && <ConfirmDialog title={t('updates.confirm.title', { node: row.name })} warning={t('updates.confirm.warning', { node: row.name, count: packages.length })} confirmLabel={t('updates.install')} busy={busy} onConfirm={() => void start()} onCancel={() => setConfirm(false)} />}
    </HudPanel>
  );
}

export default function Updates({ view, multi, canAct }: { view: View; multi: boolean; canAct: boolean }) {
  const { t } = useTranslation('mod:proxmox-ve');
  const [data, setData] = useState<Record<string, Data>>({});
  const key = [...new Set(view.nodes.map((n) => n.instanceId))].sort().join(',');
  const reload = useCallback(async () => {
    const entries = await Promise.all(key.split(',').filter(Boolean).map(async (id) => {
      try { return [id, await apiFetch<Data>(`${base(id)}/updates`)] as const; } catch { return null; }
    }));
    setData(Object.fromEntries(entries.filter((e) => e !== null)));
  }, [key]);
  useEffect(() => { void reload(); }, [reload]);
  if (!view.nodes.length) return <p className="text-sm text-hud-muted">{t('none')}</p>;
  return (
    <div className="h-full space-y-4 overflow-auto [container-type:size]" data-testid="proxmox-updates">
      {view.nodes.map((n) => <NodeCard key={`${n.instanceId}/${n.name}`} row={n} data={data[n.instanceId]} multi={multi} canAct={canAct} reload={reload} />)}
    </div>
  );
}
