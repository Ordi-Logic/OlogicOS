import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon, useModules } from '@ologicos/sdk';
import { pretty, type ToolPart } from '../api';

const STATUS_STYLE: Record<ToolPart['status'], string> = {
  running: 'text-hud-primary', ok: 'text-hud-ok', error: 'text-hud-danger', rejected: 'text-hud-warn',
};

/** Capsule HUD dépliable d'un appel d'outil MCP : module cible, outil, paramètres, statut, résultat brut. */
export function ToolCapsule({ part }: { part: ToolPart }) {
  const { t, i18n } = useTranslation('mod:ologicos-copilot');
  const { data: modules = [] } = useModules();
  const [open, setOpen] = useState(false);
  const icon = modules.find((m) => m.id === part.moduleId)?.manifest?.icon ?? (part.moduleId ? 'box' : 'server');
  const early = part.approval?.decision === 'granted' || part.approval?.decision === 'preapproved' ? part.approval.decision : null;
  const label = part.status === 'running' ? t('tool.running')
    : part.status === 'ok' ? t('tool.ok', { ms: part.durationMs ?? 0 })
    : part.status === 'rejected' ? t('tool.rejected') : t('tool.error');
  return (
    <div className="my-1.5 rounded-md border border-hud-border bg-hud-surface/70" data-testid="tool-capsule" data-status={part.status}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs">
        <Icon name={icon} size={14} />
        <span className="font-mono text-hud-primary">{part.name}</span>
        <span className="truncate text-hud-muted">{part.moduleId ?? t('tool.core')}</span>
        {early && <span className="ml-auto shrink-0 rounded-full border border-hud-warn px-1.5 text-hud-warn" data-testid="tool-granted">{t(`tool.${early}`)}</span>}
        <span className={`${early ? '' : 'ml-auto'} shrink-0 ${STATUS_STYLE[part.status]} ${part.status === 'running' ? 'hud-pulse' : ''}`}>{label}</span>
        {part.tokens !== undefined && <span className="shrink-0 text-hud-muted" title={t('tool.tokensHint')} data-testid="tool-tokens">{t('tool.tokens', { n: part.tokens.toLocaleString(i18n.language) })}</span>}
        <Icon name={open ? 'minus' : 'plus'} size={12} />
      </button>
      {open && (
        <div className="grid gap-2 border-t border-hud-border px-2.5 py-2 text-xs">
          <div><div className="hud-label mb-1">{t('tool.params')}</div><pre className="max-h-40 overflow-auto rounded border border-hud-border bg-hud-bg/60 p-2">{pretty(part.args)}</pre></div>
          {part.result !== undefined && <div><div className="hud-label mb-1">{t('tool.result')}</div><pre className="max-h-64 overflow-auto rounded border border-hud-border bg-hud-bg/60 p-2" data-testid="tool-result">{pretty(part.result)}</pre></div>}
          {part.approval && <p className="text-hud-muted">{t('tool.approval', { decision: t(`approval.decision.${part.approval.decision}`, { defaultValue: part.approval.decision }) })}</p>}
        </div>
      )}
    </div>
  );
}
