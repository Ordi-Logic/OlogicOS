import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useAction, useUserEvents } from '@ologicos/sdk';
import { api, langOf, MODULE_ID, type Approval, type ConvDetail, type ConvMeta, type Msg, type Part, type PipelineStep, type Question, type ToolPart } from './api';

interface Live { steps: PipelineStep[]; parts: Part[]; approvals: Approval[]; questions?: Question[]; running: boolean; runId: string | null; error: string | null; status: string | null }
const EMPTY: Live = { steps: [], parts: [], approvals: [], questions: [], running: false, runId: null, error: null, status: null };
const NO_META: ConvMeta = { tasks: [], followups: [], grants: [] };
const metaOf = (d: ConvDetail): ConvMeta => ({ tasks: d.tasks ?? [], followups: d.followups ?? [], grants: d.grants ?? [] });

type Act =
  | { t: 'reset' } | { t: 'start'; runId: string } | { t: 'chunk'; text: string }
  | { t: 'exec'; part: ToolPart } | { t: 'result'; callId: string; status: ToolPart['status']; durationMs: number; result: string; tokens?: number; approval?: ToolPart['approval'] }
  | { t: 'question'; q: Question } | { t: 'answered'; questionId: string }
  | { t: 'step'; step: PipelineStep } | { t: 'approval'; a: Approval } | { t: 'resolved'; approvalId: string } | { t: 'error'; code: string } | { t: 'done'; status: string };

/** Réducteur du flux temps réel : reconstitue la réponse en cours (texte et appels d'outils, dans l'ordre d'arrivée). */
export function reduceLive(s: Live, a: Act): Live {
  switch (a.t) {
    case 'reset': return EMPTY;
    case 'start': return { ...s, running: true, runId: a.runId, error: null, status: null }; // conserve les jetons arrivés avant la réponse HTTP
    case 'chunk': {
      const last = s.parts[s.parts.length - 1];
      const parts = last?.type === 'text' ? [...s.parts.slice(0, -1), { type: 'text' as const, text: last.text + a.text }] : [...s.parts, { type: 'text' as const, text: a.text }];
      return { ...s, parts };
    }
    case 'exec': return { ...s, parts: [...s.parts, a.part] };
    case 'result': return { ...s, parts: s.parts.map((p) => (p.type === 'tool' && p.id === a.callId ? { ...p, status: a.status, durationMs: a.durationMs, result: a.result, ...(a.tokens !== undefined ? { tokens: a.tokens } : {}), ...(a.approval ? { approval: a.approval } : {}) } : p)) };
    case 'question': return { ...s, questions: [...(s.questions ?? []).filter((x) => x.questionId !== a.q.questionId), a.q] };
    case 'answered': return { ...s, questions: (s.questions ?? []).filter((x) => x.questionId !== a.questionId) };
    case 'step': {
      const steps = s.steps ?? [];
      const i = a.step.step === 'extend' ? -1 : steps.findIndex((x) => x.step === a.step.step);
      return { ...s, steps: i >= 0 ? steps.map((x, j) => (j === i ? a.step : x)) : [...steps, a.step] };
    }
    case 'approval': return { ...s, approvals: [...s.approvals.filter((x) => x.approvalId !== a.a.approvalId), a.a] };
    case 'resolved': return { ...s, approvals: s.approvals.filter((x) => x.approvalId !== a.approvalId) };
    case 'error': return { ...s, error: a.code };
    case 'done': return { ...s, running: false, approvals: [], questions: [], status: a.status };
  }
}

/** Conversation courante + flux temps réel (événements privés `ologicos-copilot.*`). */
export function useChat(onListChanged: () => void) {
  const [conv, setConv] = useState<{ id: string | null; messages: Msg[]; workflowId?: string | null }>({ id: null, messages: [] });
  const [live, dispatch] = useReducer(reduceLive, EMPTY);
  const convId = useRef<string | null>(null);
  convId.current = conv.id;
  const [meta, setMeta] = useState<ConvMeta>(NO_META);
  const [sendError, setSendError] = useState<string | null>(null);
  const sending = useRef(false);
  // Plusieurs lectures peuvent se croiser : seule la plus récente écrit l'état de session (sinon une puce terminée réapparaît).
  const metaSeq = useRef(0);

  const load = useCallback(async (id: string) => {
    const seq = ++metaSeq.current;
    const d: ConvDetail = await api.conversation(id);
    if (convId.current !== id) return; // l'utilisateur a changé de conversation entre-temps
    setConv({ id: d.id, messages: d.messages, workflowId: d.workflowId ?? null });
    if (seq === metaSeq.current) setMeta(metaOf(d));
  }, []);
  const refreshMeta = useCallback(() => {
    const id = convId.current;
    if (!id) return;
    const seq = ++metaSeq.current;
    void api.conversation(id).then((d) => { if (convId.current === id && seq === metaSeq.current) setMeta(metaOf(d)); }).catch(() => {});
  }, []);

  useUserEvents(MODULE_ID, (e) => {
    const p = e.payload as Record<string, unknown> & { conversationId?: string };
    // Les premiers événements d'une nouvelle conversation peuvent précéder la réponse HTTP du POST.
    if (convId.current === null && sending.current && p.conversationId) convId.current = p.conversationId;
    const mine = p.conversationId === convId.current;
    switch (e.type.replace(`${MODULE_ID}.`, '')) {
      case 'stream-chunk': if (mine) dispatch({ t: 'chunk', text: String(p.text ?? '') }); break;
      case 'tool-executing':
        if (mine) dispatch({ t: 'exec', part: { type: 'tool', id: String(p.callId), name: String(p.name), moduleId: (p.moduleId as string | null) ?? null, args: (p.args as Record<string, unknown>) ?? {}, status: 'running' } });
        break;
      case 'tool-result': if (mine) dispatch({ t: 'result', callId: String(p.callId), status: p.status as ToolPart['status'], durationMs: Number(p.durationMs ?? 0), result: String(p.result ?? ''), tokens: typeof p.tokens === 'number' ? p.tokens : undefined, approval: p.approval as ToolPart['approval'] }); break;
      case 'run-started':
        // Exécution lancée par le serveur (réveil programmé) : le flux s'ouvre sans action de l'utilisateur.
        if (p.origin === 'followup') {
          if (mine) { dispatch({ t: 'reset' }); dispatch({ t: 'start', runId: String(p.runId ?? '') }); refreshMeta(); }
          onListChanged();
        }
        break;
      case 'question-required': onListChanged(); if (mine) dispatch({ t: 'question', q: p as unknown as Question }); break;
      case 'question-resolved': if (mine) dispatch({ t: 'answered', questionId: String(p.questionId) }); break;
      case 'tasks-updated': if (mine) setMeta((m) => ({ ...m, tasks: (p.tasks as ConvMeta['tasks']) ?? [] })); break;
      case 'followups-changed': if (mine) refreshMeta(); onListChanged(); break;
      case 'pipeline-step': if (mine) dispatch({ t: 'step', step: p as unknown as PipelineStep }); break;
      case 'approval-required': onListChanged(); if (mine) dispatch({ t: 'approval', a: p as unknown as Approval }); break;
      case 'approval-resolved': if (mine) { dispatch({ t: 'resolved', approvalId: String(p.approvalId) }); if (p.decision === 'approved') refreshMeta(); } onListChanged(); break;
      case 'error': if (mine) dispatch({ t: 'error', code: String(p.code ?? 'error') }); break;
      case 'stream-done':
        if (mine && convId.current) {
          const id = convId.current;
          void load(id).then(() => dispatch({ t: 'done', status: String(p.status ?? 'done') }));
        }
        onListChanged();
        break;
    }
  });

  // Une conversation qui tourne encore côté serveur (rechargement de la page) reprend le flux en direct.
  useEffect(() => { if (!conv.id) dispatch({ t: 'reset' }); }, [conv.id]);

  const open = useCallback(async (id: string | null) => {
    dispatch({ t: 'reset' }); setSendError(null); setMeta(NO_META);
    const seq = ++metaSeq.current;
    if (!id) { convId.current = null; setConv({ id: null, messages: [] }); return; }
    convId.current = id;
    setConv({ id, messages: [], workflowId: undefined });
    const d = await api.conversation(id);
    if (convId.current !== id) return;
    setConv({ id: d.id, messages: d.messages, workflowId: d.workflowId ?? null });
    if (seq === metaSeq.current) setMeta(metaOf(d));
    if (d.running) {
      dispatch({ t: 'start', runId: d.runId ?? '' });
      for (const a of d.pending?.approvals ?? []) dispatch({ t: 'approval', a });
      for (const q of d.pending?.questions ?? []) dispatch({ t: 'question', q });
    }
  }, []);

  const send = useCallback(async (instanceId: string, text: string, language: string, disabledModules: string[], workflowId?: string) => {
    setSendError(null); sending.current = true;
    try {
      dispatch({ t: 'reset' });
      const r = await api.chat(instanceId, { message: text, conversationId: convId.current ?? undefined, language: langOf(language), disabledModules, ...(workflowId !== undefined ? { workflowId } : {}) });
      convId.current = r.conversationId;
      setConv((c) => ({ id: r.conversationId, messages: [...c.messages, { role: 'user', content: text }], workflowId: workflowId === undefined ? c.workflowId : workflowId || null }));
      dispatch({ t: 'start', runId: r.runId });
      onListChanged();
    } catch (e) {
      setSendError(e instanceof Error ? e.message : 'error');
    } finally { sending.current = false; }
  }, [onListChanged]);

  const { run: cancel } = useAction();
  const stop = useCallback(async () => {
    const id = live.runId;
    if (id) await cancel(() => api.cancel(id), { success: true });
  }, [live.runId, cancel]);

  return { conv, meta, live, sendError, open, send, stop, setSendError, refreshMeta };
}

/**
 * Nombre d'outils chargés dans la session en cours : ceux du dernier tour routé (routage + outils chargés en cours de route).
 * Sans routage, tout le catalogue autorisé (`available`) est chargé. 0 tant qu'aucun message n'a été traité.
 */
export function sessionToolCount(messages: Msg[], liveSteps: PipelineStep[], available: number | null): number | null {
  const saved = messages.flatMap((m) => (m.role === 'assistant' ? (m.parts ?? []).flatMap((p) => (p.type === 'pipeline' ? [p.steps] : [])) : []));
  for (const steps of [liveSteps, ...saved.reverse()]) {
    const intent = steps.find((s) => s.step === 'intent');
    if (intent?.tools) return new Set([...intent.tools, ...steps.flatMap((s) => (s.step === 'extend' ? s.tools ?? [] : []))]).size;
    if (!intent && steps.some((s) => s.step === 'synthesis')) return available;
  }
  return 0;
}
