import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import { base, type AuditEntry, type Snippet } from './api';

const ENVS = ['linux', 'cisco-ios', 'proxmox-zfs', 'docker-k3s'] as const;

function Snippets({ onUse, canRun }: { onUse: (cmd: string, run: boolean) => void; canRun: boolean }) {
  const { t } = useTranslation('mod:ssh-bastion');
  const [list, setList] = useState<Snippet[]>([]);
  const [env, setEnv] = useState<string>('linux');
  useEffect(() => { apiFetch<{ snippets: Snippet[] }>(`${base}/snippets`).then((r) => setList(r.snippets)).catch(() => setList([])); }, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap gap-1" role="tablist" aria-label={t('right.snippetEnv')}>
        {ENVS.map((e) => <button key={e} type="button" role="tab" aria-selected={env === e} onClick={() => setEnv(e)} className={`rounded border px-2 py-0.5 text-xs ${env === e ? 'border-hud-accent text-hud-accent' : 'border-hud-border text-hud-muted'}`}>{t(`snippetEnv.${e}`)}</button>)}
      </div>
      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
        {list.filter((s) => s.env === env).map((s) => (
          <li key={s.id} className="rounded border border-hud-border p-1.5">
            <p className="text-xs">{s.title}</p>
            <code className="block truncate text-xs text-hud-muted" title={s.command}>{s.command}</code>
            <div className="mt-1 flex gap-1">
              <Button onClick={() => onUse(s.command, false)} disabled={!canRun} data-testid="ssh-snippet-insert">{t('right.insert')}</Button>
              {s.runDirect && <Button onClick={() => onUse(s.command, true)} disabled={!canRun}>{t('right.run')}</Button>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Audit() {
  const { t } = useTranslation('mod:ssh-bastion');
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [open, setOpen] = useState<AuditEntry | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { apiFetch<{ entries: AuditEntry[] }>(`${base}/audit?limit=50`).then((r) => setRows(r.entries)).catch(() => setErr(true)); }, []);
  const view = async (id: string) => setOpen(await apiFetch<AuditEntry>(`${base}/audit/${id}`).catch(() => null));
  if (open) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-1">
        <Button onClick={() => setOpen(null)}>← {t('right.back')}</Button>
        <p className="text-xs text-hud-muted">{open.targetName} · {new Date(open.startedAt).toLocaleString()}</p>
        {open.transcript ? <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded border border-hud-border bg-hud-bg p-2 text-xs" data-testid="ssh-transcript">{open.transcript}</pre>
          : <p className="text-xs text-hud-muted">{t('right.noTranscript')}</p>}
        {open.truncated && <p className="text-xs text-hud-warn">{t('right.truncated')}</p>}
      </div>
    );
  }
  return (
    <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
      {err && <li className="text-xs text-hud-danger">{t('loadError')}</li>}
      {!err && rows.length === 0 && <li className="text-xs text-hud-muted">{t('right.noAudit')}</li>}
      {rows.map((r) => (
        <li key={r.sessionId}>
          <button type="button" className="w-full rounded border border-hud-border p-1.5 text-left text-xs hover:border-hud-accent" onClick={() => void view(r.sessionId)}>
            <span className="block truncate">{r.targetName}</span>
            <span className="text-hud-muted">{new Date(r.startedAt).toLocaleString()} · {r.durationSec == null ? t('right.running') : `${r.durationSec}s`}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export default function RightPanel({ onSnippet, canRun, onClose }: { onSnippet: (cmd: string, run: boolean) => void; canRun: boolean; onClose: () => void }) {
  const { t } = useTranslation('mod:ssh-bastion');
  const [tab, setTab] = useState<'snippets' | 'audit'>('snippets');
  return (
    <aside className="flex h-full min-h-0 w-64 shrink-0 flex-col gap-2 border-l border-hud-border p-2" aria-label={t('right.title')}>
      <div className="flex items-center gap-1" role="tablist">
        {(['snippets', 'audit'] as const).map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`rounded px-2 py-0.5 text-sm ${tab === k ? 'bg-hud-surface text-hud-accent' : 'text-hud-muted'}`}>{t(`right.${k}`)}</button>)}
        <button type="button" className="ml-auto text-hud-muted" aria-label={t('right.hide')} onClick={onClose}>›</button>
      </div>
      {tab === 'snippets' ? <Snippets onUse={onSnippet} canRun={canRun} /> : <Audit />}
    </aside>
  );
}
