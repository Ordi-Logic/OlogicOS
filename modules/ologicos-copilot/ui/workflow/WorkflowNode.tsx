import { useEffect } from 'react';
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Icon } from '@ologicos/sdk';
import { ICON, nodeHeight, portsOf, type Case, type FlowData } from './model';

/** Libellé d'une sortie : « alors/sinon/par défaut », ou la valeur du cas (nom du spécialiste traduit). */
export function portLabel(d: Pick<FlowData, 'type' | 'params'>, port: string, t: TFunction): string {
  if (port === 'then' || port === 'else' || port === 'default') return t(`workflow.ports.${port}`);
  const value = (d.params.cases as Case[] | undefined)?.find((c) => c.id === port)?.value ?? port;
  return d.params.field === 'specialist' ? t(`specialists.${value}.name`, { defaultValue: value }) : value;
}

/** Résumé d'une ligne des paramètres d'un nœud (aucune valeur hors liste blanche affichée). */
export function summaryOf(d: FlowData, t: TFunction): string {
  const p = d.params;
  const tag = p.systemPrompt ? t('workflow.promptSet') : '';
  switch (d.type) {
    case 'intent': return [p.minConfidence != null ? `≥ ${Math.round(Number(p.minConfidence) * 100)} %` : '', p.timeoutSec != null ? `${String(p.timeoutSec)} s` : '', tag].filter(Boolean).join(' · ') || t('workflow.inherit');
    case 'switch': return `${t(`workflow.fields.${String(p.field)}`, { defaultValue: String(p.field) })} ${t(`workflow.ops.${String(p.op)}`, { defaultValue: String(p.op) })} ${p.op === 'exists' ? '' : String(p.value)}`.trim();
    case 'multiswitch': return `${t(`workflow.fields.${String(p.field)}`, { defaultValue: String(p.field) })} · ${t('workflow.casesCount', { count: ((p.cases as Case[] | undefined) ?? []).length })}`;
    case 'specialist': return p.mode === 'fixed' ? t(`specialists.${String(p.specialistId)}.name`, { defaultValue: String(p.specialistId) }) : t('workflow.fromRouter');
    case 'tools': return [p.keepSession === false ? t('workflow.noSession') : t('workflow.keepSession'), Array.isArray(p.alwaysTools) && p.alwaysTools.length ? t('workflow.alwaysCount', { count: p.alwaysTools.length }) : ''].filter(Boolean).join(' · ');
    case 'executor': return [p.maxToolIterations != null ? t('workflow.maxIterShort', { count: Number(p.maxToolIterations) }) : t('workflow.inherit'), tag].filter(Boolean).join(' · ');
    case 'guard': return p.promiseGuard === false && p.failureGuard === false ? t('workflow.off') : t('workflow.on');
    case 'plan': return t('workflow.minStepsShort', { count: Number(p.minSteps ?? 2) });
    case 'verify': return t('workflow.attemptsShort', { count: Number(p.attempts ?? 3) });
    default: return '';
  }
}

const HANDLE_TONE = (port: string) => (port === 'then' ? '!bg-hud-ok' : port === 'else' || port === 'default' ? '!bg-hud-warn' : '!bg-hud-accent');
const LABEL_TONE = (port: string) => (port === 'then' ? 'text-hud-ok' : port === 'else' || port === 'default' ? 'text-hud-warn' : 'text-hud-accent');

/** Nœud HUD : entrée à gauche, sorties à droite (une par port pour les aiguillages, réparties sur la hauteur du bloc). */
export function WorkflowNodeView({ id, data, selected }: NodeProps) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const d = data as FlowData;
  const ports = portsOf(d.type, d.params);
  const update = useUpdateNodeInternals();
  const portsKey = ports?.join('|') ?? '';
  useEffect(() => { update(id); }, [id, portsKey, update]); // les poignées changent avec les cas
  return (
    <div
      data-testid={`wf-node-${id}`} data-type={d.type} data-trace={d.trace ?? ''} style={{ minHeight: nodeHeight(d.type, d.params) }}
      className={`w-48 rounded-md border bg-hud-surface-strong/80 px-2 py-1.5 text-hud-text backdrop-blur-sm transition-opacity ${selected || d.trace === 'visited' ? 'border-hud-primary shadow-hud-glow' : 'border-hud-border'} ${d.trace === 'skipped' ? 'opacity-40' : ''}`}
    >
      {d.type !== 'input' && <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-hud-accent" />}
      <div className={`flex items-center gap-1.5 ${ports ? 'pr-24' : ''}`}>
        <span className="text-hud-primary"><Icon name={ICON[d.type]} size={14} /></span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{t(`workflow.nodes.${d.type}.name`)}</span>
      </div>
      <div className={`truncate text-[10px] text-hud-muted ${ports ? 'pr-24' : ''}`} title={summaryOf(d, t)}>{summaryOf(d, t) || ' '}</div>
      {d.type !== 'output' && !ports && <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-hud-accent" />}
      {ports?.map((port, i) => {
        const top = `${((i + 1) / (ports.length + 1)) * 100}%`;
        return (
          <span key={port}>
            <Handle id={port} type="source" position={Position.Right} style={{ top }} data-testid={`wf-port-${id}-${port}`} className={`!h-2 !w-2 !border-0 ${HANDLE_TONE(port)}`} />
            <span style={{ top }} className={`pointer-events-none absolute right-3 max-w-[6rem] -translate-y-1/2 truncate rounded bg-hud-surface-strong/90 px-1 text-[9px] ${LABEL_TONE(port)}`}>{portLabel(d, port, t)}</span>
          </span>
        );
      })}
    </div>
  );
}
