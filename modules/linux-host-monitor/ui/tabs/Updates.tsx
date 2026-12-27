import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, useModuleEvents } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { ANSI, MODULE, base, errText, post, useAction, type Pkg, type Updates } from '../useHost';

type Scope = 'security' | 'selection' | 'all';
const MAX_LINES = 2000;

export default function UpdatesTab({ instanceId, summary, canAct, onChanged }: { instanceId: string; summary: Updates | null; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [meta, setMeta] = useState<Updates | null>(summary);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<Scope | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ code: number | null; error: string | null } | null>(null);
  const act = useAction();
  const run = useRef<string | null>(null);
  const term = useRef<HTMLPreElement>(null);

  const load = async () => {
    try {
      const r = await apiFetch<{ updates: Updates | null; applyRun: { runId: string } | null }>(`${base(instanceId)}/updates`);
      setMeta(r.updates); setPkgs(r.updates?.packages ?? []); if (r.applyRun) { run.current = r.applyRun.runId; setRunning(true); }
    } catch { /* l'en-tête affiche l'erreur de chargement */ }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [instanceId, summary?.checkedAt]);
  useEffect(() => { if (term.current) term.current.scrollTop = term.current.scrollHeight; }, [lines]);

  // Terminal en direct : `update-output` (non persisté) diffusé par Socket.io.
  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type !== `${MODULE}.update-output`) return;
    const p = e.payload as { runId?: string; chunk?: string; done?: boolean; code?: number | null; error?: string | null };
    if (run.current && p.runId !== run.current) return;
    run.current ??= p.runId ?? null;
    if (p.chunk) setLines((cur) => { const text = (cur.length ? cur[cur.length - 1]! : '') + p.chunk!.replace(ANSI, ''); const parts = text.split('\n'); return [...cur.slice(0, -1), ...parts].slice(-MAX_LINES); });
    if (p.done) { setRunning(false); setResult({ code: p.code ?? null, error: p.error ?? null }); run.current = null; onChanged(); void load(); }
  });

  const total = meta?.total ?? 0;
  const secNames = useMemo(() => pkgs.filter((p) => p.security).map((p) => p.name), [pkgs]);
  const toggle = (n: string) => setSel((cur) => { const x = new Set(cur); if (x.has(n)) x.delete(n); else x.add(n); return x; });
  const check = () => void act.run(() => post(`${base(instanceId)}/updates/check`), { success: true }).then((r) => { if (r) { onChanged(); void load(); } });
  const apply = (scope: Scope) => void act.run(() => post<{ runId: string }>(`${base(instanceId)}/updates/apply`, { scope, confirm: true, ...(scope === 'selection' ? { packages: [...sel] } : {}) })).then((r) => {
    if (!r) return;
    run.current = r.runId; setConfirm(null); setLines([]); setResult(null); setRunning(true); setSel(new Set());
  });
  const locked = !canAct || running || act.busy;
  const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';

  return (
    <div className="flex flex-col gap-3" data-testid="lhm-updates">
      <div className="flex flex-wrap items-center gap-4" data-testid="lhm-counters">
        <span><b className="text-xl tabular-nums" data-testid="lhm-cnt-total">{meta?.manager ? total : '—'}</b> <span className="text-xs text-hud-muted">{t('updates.total')}</span></span>
        <span><b className="text-xl tabular-nums text-hud-danger" data-testid="lhm-cnt-security">{meta?.securityKnown ? meta.security : '—'}</b> <span className="text-xs text-hud-muted">{t('updates.security')}</span></span>
        <span><b className="text-xl tabular-nums text-hud-warn" data-testid="lhm-cnt-kernel">{meta?.manager ? meta.kernel : '—'}</b> <span className="text-xs text-hud-muted">{t('updates.kernel')}</span></span>
        <span className="text-xs text-hud-muted">{meta?.manager ? t('updates.manager', { manager: meta.manager }) : ''}{meta?.checkedAt ? ` · ${t('updates.checkedAt', { time: new Date(meta.checkedAt).toLocaleString() })}` : ''}</span>
        <Button className="ml-auto" disabled={locked} onClick={check}>{t('updates.check')}</Button>
      </div>
      {meta?.stale && <p role="alert" className="text-xs text-hud-warn" data-testid="lhm-stale">{t('updates.stale', { reason: errText(t, meta.error ?? null) })}</p>}
      {meta?.refreshError && <p role="alert" className="text-xs text-hud-warn">{t('updates.refreshError', { reason: errText(t, meta.refreshError) })}</p>}
      {meta && !meta.securityKnown && meta.manager && <p className="text-xs text-hud-muted" data-testid="lhm-nosec">{t('updates.securityUnknown')}</p>}
      {meta?.localDbOnly && <p className="text-xs text-hud-muted">{t('updates.localDb')}</p>}
      {act.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" data-testid="lhm-apply-security" disabled={locked || !meta?.securityKnown || !secNames.length} onClick={() => setConfirm('security')}>{t('updates.installSecurity')}</Button>
        <Button data-testid="lhm-apply-selection" disabled={locked || !sel.size || meta?.manager === 'pacman'} onClick={() => setConfirm('selection')}>{t('updates.installSelection', { count: sel.size })}</Button>
        <Button data-testid="lhm-apply-all" disabled={locked || !total} onClick={() => setConfirm('all')}>{t('updates.installAll')}</Button>
      </div>
      {pkgs.length === 0 ? <p className="text-sm text-hud-muted" data-testid="lhm-uptodate">{meta?.manager ? t('updates.none') : t('updates.noAudit')}</p> : (
        <div className="max-h-72 overflow-auto"><table className="w-full text-sm" data-testid="lhm-pkgs">
          <thead><tr><th className={th} /><th className={th}>{t('updates.name')}</th><th className={th}>{t('updates.versions')}</th><th className={th}>{t('updates.repo')}</th><th className={th} /></tr></thead>
          <tbody>{pkgs.map((p) => (
            <tr key={`${p.name}${p.arch ?? ''}`} className="border-t border-hud-border/40">
              <td className="px-2 py-1"><input type="checkbox" aria-label={p.name} checked={sel.has(p.name)} disabled={locked} onChange={() => toggle(p.name)} /></td>
              <td className="px-2 py-1">{p.name}{p.arch ? <span className="text-xs text-hud-muted">.{p.arch}</span> : null}</td>
              <td className="px-2 py-1 text-xs tabular-nums">{p.current ?? '?'} → {p.candidate}</td>
              <td className="px-2 py-1 text-xs text-hud-muted">{p.repo ?? '—'}</td>
              <td className="px-2 py-1 text-xs">{p.security && <span className="mr-1 rounded border border-current px-1 text-hud-danger" data-testid="lhm-sec-badge">{t('updates.secBadge')}</span>}{p.kernel && <span className="rounded border border-current px-1 text-hud-warn">{t('updates.kernelBadge')}</span>}</td>
            </tr>))}</tbody></table></div>)}
      <section aria-label={t('updates.terminal')}>
        <div className="mb-1 flex items-center gap-2 text-xs text-hud-muted"><span className="hud-label">{t('updates.terminal')}</span>
          {running && <span className="text-hud-primary" data-testid="lhm-running">{t('updates.running')}</span>}
          {result && <span data-testid="lhm-result" className={result.code === 0 && !result.error ? 'text-hud-ok' : 'text-hud-danger'}>{result.error ? t('updates.failedCode', { code: errText(t, result.error) }) : result.code === 0 ? t('updates.done') : t('updates.exit', { code: result.code })}</span>}</div>
        <pre ref={term} data-testid="lhm-terminal" className="h-56 overflow-auto whitespace-pre-wrap rounded border border-hud-border bg-hud-bg p-2 font-mono text-xs text-hud-text">{lines.join('\n') || t('updates.terminalEmpty')}</pre>
      </section>
      {confirm && (
        <ConfirmDialog title={t(`updates.confirm.${confirm}.title`)} warning={t(`updates.confirm.${confirm}.warn`, { count: confirm === 'security' ? secNames.length : confirm === 'selection' ? sel.size : total })}
          confirmLabel={t('updates.install')} busy={act.busy} error={errText(t, act.error)} onCancel={() => setConfirm(null)} onConfirm={() => apply(confirm)} />)}
    </div>
  );
}
