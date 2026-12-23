import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, Markdown, inputClass, useIsPocket } from '@ologicos/sdk';
import { api, type Approval, type ConvMeta, type Msg, type Part, type PipelineStep, type Question, type ToolPart } from '../api';
import { ApprovalCard } from './ApprovalCard';
import { QuestionCard } from './QuestionCard';
import { SessionBar } from './SessionBar';
import { ToolCapsule } from './ToolCapsule';
import { PipelineGraph } from './PipelineGraph';
import { PromptChips, PromptEditor, useQuickPrompts } from './QuickPrompts';

function Parts({ parts, approvals, questions = [] }: { parts: Part[]; approvals: Approval[]; questions?: Question[] }) {
  // Après un rechargement, l'appel d'outil en attente n'est pas dans le flux : sa carte s'affiche en fin de réponse.
  const calls = new Set(parts.flatMap((p) => (p.type === 'tool' ? [p.id] : [])));
  return (
    <>
      {parts.map((p, i) => (p.type === 'pipeline' ? null : p.type === 'text'
        ? <Markdown key={i}>{p.text}</Markdown>
        : (
          <div key={p.id}>
            <ToolCapsule part={p} />
            {approvals.filter((a) => a.callId === p.id).map((a) => <ApprovalCard key={a.approvalId} approval={a} />)}
            {questions.filter((q) => q.callId === p.id).map((q) => <QuestionCard key={q.questionId} question={q} />)}
          </div>
        )))}
      {approvals.filter((a) => !calls.has(a.callId)).map((a) => <ApprovalCard key={a.approvalId} approval={a} />)}
      {questions.filter((q) => !calls.has(q.callId)).map((q) => <QuestionCard key={q.questionId} question={q} />)}
    </>
  );
}

/** Graphe du cheminement : étapes persistées (message) ou en direct, outils déduits des parties de la réponse. */
function PipelineOf({ parts = [], steps, query, running }: { parts?: Part[]; steps?: PipelineStep[]; query: string; running: boolean }) {
  const saved = parts.find((p) => p.type === 'pipeline');
  const list = steps ?? (saved?.type === 'pipeline' ? saved.steps : []);
  if (!list.length) return null;
  return <PipelineGraph query={query} steps={list} tools={parts.filter((p): p is ToolPart => p.type === 'tool')} running={running} />;
}

const CHIPS = ['health', 'incidents', 'power', 'backups'] as const;
const DESKTOP_CHIPS = ['health', 'updates', 'alerts'] as const;

interface SpeechRec { lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null; start: () => void; stop: () => void }
type SpeechCtor = new () => SpeechRec;
const speechCtor = (): SpeechCtor | undefined => {
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

const Bubble = ({ role, children }: { role: 'user' | 'assistant'; children: React.ReactNode }) => (
  <div className={`rounded-lg border px-3 py-2 ${role === 'user' ? 'ml-8 border-hud-accent bg-hud-accent/10' : 'mr-4 border-hud-border bg-hud-surface/60'}`}>{children}</div>
);

/** « Mauvaise réponse » : ajoute la demande au banc d'évaluation, à relire par un administrateur. */
function FlagButton({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const [state, setState] = useState<'idle' | 'done' | 'error'>('idle');
  if (state === 'done') return <p className="mt-1 text-xs text-hud-ok" role="status">{t('chat.flagged')}</p>;
  return (
    <button type="button" className="mt-1 text-xs text-hud-muted underline hover:text-hud-warn" data-testid="flag-answer"
      onClick={() => void api.flag(conversationId).then(() => setState('done'), () => setState('error'))}>{t(state === 'error' ? 'chat.flagError' : 'chat.flag')}</button>
  );
}

/** Flux de discussion : messages persistés + réponse en direct (jetons, capsules d'outils, cartes d'approbation). */
export function ChatFlow({ messages, live, running, error, sendError, disabled, readOnlyMode, showPipeline, onSend, onStop, conversationId = null, meta, onMetaChanged = () => {} }: {
  conversationId?: string | null; meta?: ConvMeta; onMetaChanged?: () => void;
  messages: Msg[]; live: { parts: Part[]; approvals: Approval[]; questions?: Question[]; steps: PipelineStep[] }; showPipeline: boolean; running: boolean; error: string | null; sendError: string | null;
  disabled: boolean; readOnlyMode: boolean; onSend: (text: string) => void; onStop: () => void;
}) {
  const { t, i18n } = useTranslation('mod:ologicos-copilot');
  const pocket = useIsPocket();
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const { saved, save } = useQuickPrompts();
  const prompts = saved ?? (pocket ? CHIPS.map((k) => `pocket.chips.${k}`) : DESKTOP_CHIPS.map((k) => `prompts.${k}`)).map((k) => ({ label: t(`${k}.label`), text: t(`${k}.text`) }));
  const [listening, setListening] = useState(false);
  const rec = useRef<SpeechRec | null>(null);
  const canDictate = pocket && typeof window !== 'undefined' && !!speechCtor();
  useEffect(() => () => rec.current?.stop(), []);
  // Dictée vocale native du navigateur (Web Speech API) : le texte transcrit remplit la zone de saisie, jamais envoyé automatiquement.
  const dictate = () => {
    if (listening) { rec.current?.stop(); return; }
    const Ctor = speechCtor(); if (!Ctor) return;
    const r = new Ctor();
    r.lang = i18n.language === 'en' ? 'en-US' : 'fr-FR'; r.interimResults = false;
    r.onresult = (e) => { const said = Array.from(e.results).map((x) => x[0]?.transcript ?? '').join(' ').trim(); if (said) setText((v) => (v ? `${v} ${said}` : said)); };
    r.onend = () => setListening(false); r.onerror = () => setListening(false);
    rec.current = r; setListening(true); r.start();
  };
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [messages.length, live.parts.length, live.approvals.length, live.questions?.length, live.parts]);

  const submit = () => { const v = text.trim(); if (!v || running || disabled) return; setText(''); onSend(v); };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } };
  const errKey = error ?? (sendError && sendError !== 'error' ? sendError : sendError ? 'error' : null);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t('chat.label')}>
      <div className="relative min-h-0 flex-1 space-y-3 overflow-auto p-3" aria-live="polite" data-testid="chat-flow">
        {messages.length === 0 && !running && <p className="mt-6 text-center text-sm text-hud-muted">{t('chat.empty')}</p>}
        {messages.length === 0 && !running && (editing
          ? <PromptEditor initial={prompts} onSave={save} onClose={() => setEditing(false)} />
          : <PromptChips items={prompts} disabled={disabled} centered onPick={onSend} onEdit={() => setEditing(true)} />
        )}
        {messages.map((m, i) => (
          <Bubble key={i} role={m.role}>
            {m.role === 'user' ? (m.origin === 'followup'
              ? <details className="text-xs text-hud-muted" data-testid="wake-message"><summary>{t('followups.wake')}</summary><p className="mt-1 whitespace-pre-wrap">{m.content}</p></details>
              : <p className="whitespace-pre-wrap text-sm">{m.content}</p>) : (
              <>
                {showPipeline && <PipelineOf parts={m.parts} query={messages.slice(0, i).reverse().find((x) => x.role === 'user')?.content ?? ''} running={false} />}
                <Parts parts={m.parts?.length ? m.parts : [{ type: 'text', text: m.content }]} approvals={[]} />
                {m.status === 'cancelled' && <p className="mt-1 text-xs text-hud-warn">{t('chat.cancelled')}</p>}
                {m.status === 'truncated' && <p className="mt-1 text-xs text-hud-warn">{t('chat.truncated')}</p>}
                {conversationId && !running && i === messages.length - 1 && <FlagButton conversationId={conversationId} />}
                {m.status === 'limit' && <p className="mt-1 text-xs text-hud-warn">{t('chat.limit')}</p>}
                {m.errorCode && <p role="alert" className="mt-1 text-xs text-hud-danger">{t(`errors.${m.errorCode}`, { defaultValue: t('errors.error') })}</p>}
              </>
            )}
          </Bubble>
        ))}
        {(running || live.parts.length > 0) && running && (
          <Bubble role="assistant">
            {showPipeline && <PipelineOf parts={live.parts} steps={live.steps} query={[...messages].reverse().find((x) => x.role === 'user')?.content ?? ''} running />}
            <Parts parts={live.parts} approvals={live.approvals} questions={live.questions} />
            <p className="mt-1 text-xs text-hud-primary hud-pulse" role="status">{live.approvals.length ? t('chat.waitingApproval') : live.questions?.length ? t('chat.waitingAnswer') : t('chat.thinking')}</p>
          </Bubble>
        )}
        {errKey && <p role="alert" className="text-sm text-hud-danger">{t(`errors.${errKey}`, { defaultValue: t('errors.error') })}</p>}
        <div ref={end} />
      </div>
      <div className="shrink-0 border-t border-hud-border p-2">
        {meta && <SessionBar conversationId={conversationId} meta={meta} onChanged={onMetaChanged} />}
        {readOnlyMode && <p className="mb-1 text-xs text-hud-warn">{t('chat.readOnlyMode')}</p>}
        <div className="flex items-end gap-2">
          <textarea
            className={`${inputClass} min-h-[2.5rem] resize-none`} rows={2} value={text} disabled={disabled}
            aria-label={t('chat.input')} placeholder={t('chat.placeholder')} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
          />
          {running
            ? <Button variant="danger" className={pocket ? 'min-h-11' : ''} onClick={onStop}>{t('chat.stop')}</Button>
            : <Button variant="primary" className={pocket ? 'min-h-11' : ''} disabled={disabled || !text.trim()} onClick={submit}>{t('chat.send')}</Button>}
          {canDictate && !running && (
            <Button aria-pressed={listening} aria-label={t(listening ? 'chat.dictateStop' : 'chat.dictate')} data-testid="chat-dictate" className={`min-h-11 min-w-11 ${listening ? '!border-hud-danger !text-hud-danger hud-pulse' : ''}`} onClick={dictate}><Icon name="activity" size={16} /></Button>
          )}
        </div>
      </div>
    </section>
  );
}
