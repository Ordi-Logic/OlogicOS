import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@ologicos/sdk';
import type { PipelineStep, ToolPart } from '../api';
import { ToolCapsule } from './ToolCapsule';

type Tone = 'run' | 'ok' | 'warn' | 'danger';
interface GNode { key: string; kind: 'request' | 'intent' | 'specialist' | 'tool' | 'synthesis'; label: string; tone: Tone; icon: string; step?: PipelineStep; tool?: ToolPart }

const TONE_BORDER: Record<Tone, string> = { run: 'border-hud-primary hud-pulse', ok: 'border-hud-accent', warn: 'border-hud-warn', danger: 'border-hud-danger' };
const TONE_TEXT: Record<Tone, string> = { run: 'text-hud-primary', ok: 'text-hud-ok', warn: 'text-hud-warn', danger: 'text-hud-danger' };
const toneOf = (s?: PipelineStep): Tone => (!s ? 'run' : s.status === 'running' ? 'run' : s.status === 'ok' ? 'ok' : s.status === 'fallback' || s.status === 'cancelled' ? 'warn' : 'danger');
const toolTone = (t: ToolPart): Tone => (t.status === 'running' ? 'run' : t.status === 'ok' ? 'ok' : t.status === 'rejected' ? 'warn' : 'danger');

export const fmtMs = (ms?: number) => (ms === undefined ? '' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

function Arrow({ tone, active }: { tone: Tone; active: boolean }) {
  // Flèche animée : cyan (primaire) quand le trajet est nominal, ambre pour un repli ou une attente.
  const cls = tone === 'warn' || tone === 'danger' ? 'stroke-hud-warn' : 'stroke-hud-primary';
  return (
    <svg width="28" height="12" viewBox="0 0 28 12" aria-hidden="true" className={`shrink-0 ${active ? 'hud-pulse' : ''}`}>
      <path d="M1 6h22 M18 2l5 4-5 4" className={cls} fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Diagramme HUD du cheminement d'une requête : [Requête] → [Routeur] → [Spécialiste] → [Outils] → [Synthèse].
 * Chaque nœud est un bouton qui déplie ses détails (outils retenus, justification du routeur, arguments/résultats MCP déjà masqués).
 */
export function PipelineGraph({ query, steps, tools, running }: { query: string; steps: PipelineStep[]; tools: ToolPart[]; running: boolean }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const [sel, setSel] = useState<string | null>(null);
  const by = (n: string) => steps.find((s) => s.step === n);
  const intent = by('intent'); const spec = by('specialist'); const syn = by('synthesis');
  const specName = (id?: string) => (id ? t(`specialists.${id}.name`, { defaultValue: id }) : '');

  const nodes: GNode[] = [{ key: 'request', kind: 'request', label: t('pipeline.nodes.request'), tone: 'ok', icon: 'user' }];
  if (intent) {
    const d = fmtMs(intent.durationMs);
    nodes.push({ key: 'intent', kind: 'intent', label: `${t('pipeline.nodes.intent')}${d ? ` (${d})` : ''}`, tone: toneOf(intent), icon: 'radar', step: intent });
  }
  if (spec?.specialistId) nodes.push({ key: 'specialist', kind: 'specialist', label: specName(spec.specialistId), tone: toneOf(spec), icon: 'layers', step: spec });
  for (const tp of tools) nodes.push({ key: `tool:${tp.id}`, kind: 'tool', label: tp.name, tone: toolTone(tp), icon: 'plug', tool: tp });
  if (syn) {
    const d = fmtMs(syn.durationMs);
    nodes.push({ key: 'synthesis', kind: 'synthesis', label: `${t('pipeline.nodes.synthesis')}${d ? ` (${d})` : ''}`, tone: toneOf(syn), icon: 'cpu', step: syn });
  }
  const selected = nodes.find((n) => n.key === sel) ?? null;
  const summary = nodes.map((n) => n.label).join(' → ');

  return (
    <div className="mt-2 rounded-md border border-hud-border bg-hud-bg/50 p-2" data-testid="pipeline-graph" role="group" aria-label={t('pipeline.title')}>
      <p className="sr-only">{summary}</p>
      <ol className="flex flex-wrap items-center gap-y-2">
        {nodes.map((n, i) => (
          <li key={n.key} className="flex items-center">
            {i > 0 && <Arrow tone={n.tone} active={running && (n.tone === 'run' || nodes[i - 1]!.tone === 'run')} />}
            <button
              type="button" aria-expanded={sel === n.key} onClick={() => setSel(sel === n.key ? null : n.key)} data-node={n.kind} data-tone={n.tone}
              className={`flex max-w-[16rem] items-center gap-1.5 rounded-md border bg-hud-surface/70 px-2 py-1 text-xs ${TONE_BORDER[n.tone]} ${sel === n.key ? 'shadow-hud-glow' : ''}`}
            >
              <Icon name={n.icon} size={13} />
              <span className={`truncate ${n.kind === 'tool' ? 'font-mono' : ''} ${TONE_TEXT[n.tone]}`}>{n.label}</span>
            </button>
          </li>
        ))}
      </ol>
      {selected && <NodeDetails node={selected} query={query} />}
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex gap-2"><dt className="hud-label shrink-0">{k}</dt><dd className="min-w-0 break-words">{children}</dd></div>;
}

function NodeDetails({ node, query }: { node: GNode; query: string }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const s = node.step;
  return (
    <div className="mt-2 border-t border-hud-border pt-2 text-xs" data-testid="pipeline-details">
      {node.kind === 'request' && <p className="whitespace-pre-wrap">{query}</p>}
      {node.kind === 'tool' && node.tool && <ToolCapsule part={node.tool} />}
      {node.kind === 'intent' && s && (
        <dl className="grid gap-1">
          <Row k={t('pipeline.model')}>{s.model ?? '—'}</Row>
          <Row k={t('pipeline.duration')}>{fmtMs(s.durationMs) || '—'}</Row>
          <Row k={t('pipeline.specialist')}>{t(`specialists.${s.specialistId}.name`, { defaultValue: s.specialistId ?? '—' })}</Row>
          <Row k={t('pipeline.toolsLoaded')}>{t('pipeline.loadedOf', { loaded: s.loaded ?? 0, total: s.total ?? 0 })}</Row>
          {!!s.recipe && <Row k={t('pipeline.recipe')}>{t(`pipeline.recipes.${s.recipe}`, { defaultValue: s.recipe })}</Row>}
          {!!s.sessionTools && <Row k={t('pipeline.sessionTools')}>{t('pipeline.sessionToolsCount', { count: s.sessionTools })}</Row>}
          {s.tools && <Row k={t('pipeline.tools')}><span className="font-mono">{s.tools.join(', ')}</span></Row>}
          {s.status === 'fallback'
            ? <Row k={t('pipeline.fallback')}><span className="text-hud-warn">{t(`errors.${s.reason}`, { defaultValue: t('pipeline.fallbackGeneric') })}</span></Row>
            : <>
              <Row k={t('pipeline.reasoning')}>{s.reasoning || '—'}</Row>
              <Row k={t('pipeline.confidence')}>{Math.round((s.confidence ?? 0) * 100)} %</Row>
            </>}
        </dl>
      )}
      {node.kind === 'specialist' && s && (
        <dl className="grid gap-1">
          <Row k={t('pipeline.specialist')}>{t(`specialists.${s.specialistId}.name`, { defaultValue: s.specialistId ?? '—' })}</Row>
          <Row k={t('pipeline.domain')}>{t(`specialists.${s.specialistId}.domain`, { defaultValue: '—' })}</Row>
        </dl>
      )}
      {node.kind === 'synthesis' && s && (
        <dl className="grid gap-1">
          <Row k={t('pipeline.model')}>{s.model ?? '—'}</Row>
          <Row k={t('pipeline.duration')}>{fmtMs(s.durationMs) || '—'}</Row>
          {s.tokens && <Row k={t('pipeline.tokens')}>{s.tokens.estimated ? '≈ ' : ''}{t('pipeline.tokensValue', { in: s.tokens.in, out: s.tokens.out })}</Row>}
        </dl>
      )}
    </div>
  );
}
