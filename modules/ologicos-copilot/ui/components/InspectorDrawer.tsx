import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, inputClass, useAuthRole, useIsPocket } from '@ologicos/sdk';
import { api, pretty, type ToolCatalog, type ToolDef } from '../api';

function Tester({ tool }: { tool: ToolDef }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const [args, setArgs] = useState('{\n  \n}');
  const [confirm, setConfirm] = useState(false);
  const [out, setOut] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(args || '{}'); } catch { setOut({ error: true, text: t('inspector.badJson') }); return; }
    setBusy(true);
    try {
      const r = await api.testTool(tool.name, parsed, confirm);
      setOut({ error: r.isError, text: r.isError ? String(r.message) : `${pretty(r.result)}\n// ${r.durationMs} ms` });
    } catch (e) { setOut({ error: true, text: t(`inspector.errors.${e instanceof Error ? e.message : 'x'}`, { defaultValue: t('inspector.failed') }) }); }
    setBusy(false);
  };
  return (
    <div className="mt-1 grid gap-1.5">
      <textarea className={`${inputClass} font-mono text-xs`} rows={4} aria-label={t('inspector.args')} value={args} onChange={(e) => setArgs(e.target.value)} />
      {!tool.readOnly && <label className="flex items-center gap-1.5 text-xs text-hud-warn"><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />{t('inspector.confirm')}</label>}
      <Button onClick={() => void run()} disabled={busy || (!tool.readOnly && !confirm)}>{t('inspector.run')}</Button>
      {out && <pre role="status" className={`max-h-40 overflow-auto rounded border border-hud-border bg-hud-bg/60 p-2 text-xs ${out.error ? 'text-hud-danger' : ''}`}>{out.text}</pre>}
    </div>
  );
}

/** Tiroir droit « MCP Inspector » : catalogue par module, activation pour la session, interdiction globale (admin), test manuel (admin). */
export function InspectorDrawer({ catalog, disabled, onToggleModule, onSetAll, onChanged, onClose }: {
  catalog: ToolCatalog | null; disabled: string[]; onToggleModule: (id: string) => void; onSetAll: (on: boolean) => void; onChanged: () => void; onClose: () => void;
}) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const pocket = useIsPocket();
  const isAdmin = useAuthRole(['admin']);
  const [testing, setTesting] = useState<string | null>(null);
  const [err, setErr] = useState(false);

  const deny = async (kind: 'module' | 'tool', id: string, on: boolean) => {
    if (!catalog) return;
    const p = catalog.policy;
    const next = kind === 'module'
      ? { deniedModules: on ? [...p.deniedModules, id] : p.deniedModules.filter((x) => x !== id), deniedTools: p.deniedTools }
      : { deniedModules: p.deniedModules, deniedTools: on ? [...p.deniedTools, id] : p.deniedTools.filter((x) => x !== id) };
    try { await api.setPolicy(next); setErr(false); onChanged(); } catch { setErr(true); }
  };

  return (
    <aside className={pocket ? 'absolute inset-0 z-20 flex flex-col bg-hud-surface-strong' : 'flex w-72 shrink-0 flex-col border-l border-hud-border'} aria-label={t('inspector.title')} data-testid="inspector">
      <header className="flex items-center justify-between border-b border-hud-border px-2 py-1.5"><h3 className="hud-label !text-hud-primary">{t('inspector.title')}</h3>
        <button type="button" aria-label={t('inspector.close')} className="text-hud-muted hover:text-hud-primary" onClick={onClose}><Icon name="x" size={14} /></button></header>
      <div className="min-h-0 flex-1 overflow-auto p-2 text-xs">
        {err && <p role="alert" className="mb-1 text-hud-danger">{t('inspector.failed')}</p>}
        {!catalog && <p className="text-hud-muted">{t('loading')}</p>}
        {catalog && (
          <div className="mb-2 flex gap-2">
            <Button onClick={() => onSetAll(true)}>{t('inspector.enableAll')}</Button>
            <Button onClick={() => onSetAll(false)}>{t('inspector.disableAll')}</Button>
          </div>
        )}
        {catalog?.modules.map((m) => {
          const tools = catalog.tools.filter((x) => (x.moduleId ?? 'core') === m.id);
          const off = disabled.includes(m.id);
          return (
            <details key={m.id} className="mb-1.5 rounded border border-hud-border">
              <summary className="flex cursor-pointer items-center gap-2 px-2 py-1">
                <span className={`font-medium ${m.denied ? 'text-hud-muted line-through' : 'text-hud-primary'}`}>{m.id}</span>
                <span className="text-hud-muted">{m.activeCount}/{m.toolCount}</span>
              </summary>
              <div className="grid gap-1 border-t border-hud-border p-2">
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={!off && !m.denied} disabled={m.denied} onChange={() => onToggleModule(m.id)} />{t('inspector.enabledSession')}</label>
                {isAdmin && m.id !== 'core' && <label className="flex items-center gap-1.5 text-hud-warn"><input type="checkbox" checked={m.denied} onChange={(e) => void deny('module', m.id, e.target.checked)} />{t('inspector.denyGlobal')}</label>}
                <ul className="mt-1 grid gap-1">
                  {tools.map((tool) => (
                    <li key={tool.name} className="rounded bg-hud-bg/40 p-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`font-mono ${tool.allowed ? '' : 'text-hud-muted line-through'}`}>{tool.name}</span>
                        <span className={`rounded px-1 ${tool.readOnly ? 'bg-hud-ok/20 text-hud-ok' : tool.destructive ? 'bg-hud-danger/20 text-hud-danger' : 'bg-hud-warn/20 text-hud-warn'}`}>
                          {tool.readOnly ? t('inspector.readOnly') : tool.destructive ? t('inspector.destructive') : t('inspector.modifies')}
                        </span>
                      </div>
                      <p className="mt-0.5 text-hud-muted">{tool.description}</p>
                      {isAdmin && (
                        <div className="mt-1 flex flex-wrap gap-2">
                          <button type="button" className="text-hud-primary underline" onClick={() => setTesting(testing === tool.name ? null : tool.name)}>{t('inspector.test')}</button>
                          <label className="flex items-center gap-1 text-hud-warn"><input type="checkbox" checked={catalog.policy.deniedTools.includes(tool.name)} onChange={(e) => void deny('tool', tool.name, e.target.checked)} />{t('inspector.deny')}</label>
                        </div>
                      )}
                      {testing === tool.name && <Tester tool={tool} />}
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          );
        })}
      </div>
    </aside>
  );
}
