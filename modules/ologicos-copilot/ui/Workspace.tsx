import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton, useAuthRole, useInstances, useIsPocket, useWorkspaceHandoff, type WorkspaceProps, useAction } from '@ologicos/sdk';
import { api, MODULE_ID, type ConvSummary, type ToolCatalog } from './api';
import { sessionToolCount, useChat } from './useChat';
import { Sidebar } from './components/Sidebar';
import { ChatFlow } from './components/ChatFlow';
import { InspectorDrawer } from './components/InspectorDrawer';
import { MemoryPanel } from './components/MemoryPanel';
import { WorkflowEditor } from './workflow/WorkflowEditor';
import { registerSpecialistNames } from './specialistNames';
import { WorkflowPicker } from './components/WorkflowPicker';

/** OlogicOS Co-Pilot : historique | discussion | inspecteur MCP. */
export default function Workspace({ initialInstanceId, initialRef }: WorkspaceProps) {
  const { t, i18n } = useTranslation('mod:ologicos-copilot');
  const { data: instances = [] } = useInstances(MODULE_ID);
  const canAct = useAuthRole(['admin', 'operator']);
  const isAdmin = useAuthRole(['admin']);
  const [editing, setEditing] = useState(false);
  // Workflow de la conversation (vide = défaut de l'instance) ; suit la conversation ouverte, et reste le choix courant pour une nouvelle.
  const [workflowChoice, setWorkflowChoice] = useState('');
  const [instanceId, setInstanceId] = useState<string | undefined>(initialInstanceId);
  const [list, setList] = useState<ConvSummary[]>([]);
  const [catalog, setCatalog] = useState<ToolCatalog | null>(null);
  const pocket = useIsPocket();
  const [drawer, setDrawer] = useState(false);
  const [history, setHistory] = useState(false);
  // Historique repliable (préférence locale) ; toujours masqué dans l'éditeur de workflows.
  const [sideOpen, setSideOpen] = useState(() => { try { return localStorage.getItem('ologicos-copilot.sidebar') !== '0'; } catch { return true; } });
  const toggleSide = () => { const v = !sideOpen; setSideOpen(v); try { localStorage.setItem('ologicos-copilot.sidebar', v ? '1' : '0'); } catch { /* stockage indisponible */ } };
  const editorOpen = editing && isAdmin;
  const [memory, setMemory] = useState(false);
  const [disabledModules, setDisabledModules] = useState<string[]>([]);
  // Cheminement (pipeline) : défaut de l'instance, surchargé par la bascule locale de l'utilisateur.
  const [pipelinePref, setPipelinePref] = useState<boolean | null>(() => { try { const v = localStorage.getItem('ologicos-copilot.pipeline'); return v === null ? null : v === '1'; } catch { return null; } });

  const act = useAction();
  const refreshList = useCallback(() => { void api.conversations().then((r) => setList(r.conversations)).catch(() => {}); }, []);
  const refreshCatalog = useCallback(() => { void api.tools().then(setCatalog).catch(() => {}); }, []);
  const chat = useChat(refreshList);
  useEffect(() => { refreshList(); refreshCatalog(); void api.specialists().then((r) => registerSpecialistNames(r.specialists)).catch(() => {}); }, [refreshList, refreshCatalog]);

  // Notification d'approbation touchée : ouvre la conversation, dont la carte en attente se réaffiche.
  const [handled, setHandled] = useState(false);
  const openRef = useRef(chat.open);
  openRef.current = chat.open;
  useEffect(() => {
    if (!initialRef) return;
    setHandled(false);
    void api.approval(initialRef).then((r) => openRef.current(r.conversationId)).catch(() => setHandled(true));
  }, [initialRef]);

  useEffect(() => { if (chat.conv.id) setWorkflowChoice(chat.conv.workflowId ?? ''); }, [chat.conv.id, chat.conv.workflowId]);

  // Instance par défaut : la première activée.
  useEffect(() => { if (!instanceId) setInstanceId(instances.find((i) => i.enabled)?.id); }, [instances, instanceId]);

  const lang = i18n.language;
  const showPipeline = pipelinePref ?? (instances.find((i) => i.id === instanceId)?.config?.showPipelineDefault === true);
  const togglePipeline = () => { const v = !showPipeline; setPipelinePref(v); try { localStorage.setItem('ologicos-copilot.pipeline', v ? '1' : '0'); } catch { /* stockage indisponible */ } };
  const sendRef = useRef(chat.send);
  sendRef.current = chat.send;
  // Prompt déposé par le Widget : nouvelle session sur l'instance choisie, lancée immédiatement.
  useWorkspaceHandoff(MODULE_ID, (h) => {
    const id = h.instanceId ?? instanceId;
    if (h.instanceId) setInstanceId(h.instanceId);
    if (id && h.prompt) void chat.open(null).then(() => sendRef.current(id, h.prompt!, lang, disabledModules, canAct ? workflowChoice : undefined));
  });

  const activeCount = catalog ? catalog.tools.filter((x) => x.allowed && !disabledModules.includes(x.moduleId ?? 'core')).length : null;
  const toggleModule = (id: string) => setDisabledModules((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));
  const remove = async (id: string) => {
    const removed = await act.run(async () => { await api.remove(id); return true; }, { success: true });
    if (removed && chat.conv.id === id) await chat.open(null);
    refreshList();
  };

  return (
    <div className="relative flex h-full min-h-0 text-hud-text" data-testid="copilot-workspace">
      {(pocket ? history : sideOpen && !editorOpen) && (
        <div className={pocket ? 'absolute inset-y-0 left-0 z-20 flex w-72 max-w-[85%] bg-hud-surface-strong shadow-hud-glow' : 'flex'}>
          <Sidebar
            conversations={list} currentId={chat.conv.id} instanceId={instanceId} onInstance={setInstanceId}
            onSelect={(id) => { void chat.open(id); setHistory(false); }} onNew={() => { void chat.open(null); setHistory(false); }} onDelete={(id) => void remove(id)}
            toolCount={activeCount} sessionCount={sessionToolCount(chat.conv.messages, chat.live.steps, activeCount)} busy={chat.live.running} wide={pocket}
          />
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-hud-border px-2 py-1">
          {pocket ? <IconButton icon="list" label={t('sidebar.toggle')} className="!h-11 !w-11" aria-pressed={history} onClick={() => setHistory((h) => !h)} />
            : editorOpen ? <span /> : <IconButton icon="list" label={sideOpen ? t('sidebar.collapse') : t('sidebar.expand')} aria-pressed={sideOpen} onClick={toggleSide} />}
          <div className="flex items-center gap-1">
            {canAct && !pocket && <WorkflowPicker value={workflowChoice} onChange={setWorkflowChoice} disabled={chat.live.running} />}
            <IconButton icon="database" label={t('memory.toggle')} aria-pressed={memory} onClick={() => setMemory((m) => !m)} />
            {isAdmin && !pocket && <IconButton icon="layers" label={t('workflow.toggle')} aria-pressed={editing} onClick={() => setEditing((e) => !e)} />}
            <IconButton icon="radar" label={t('pipeline.toggle')} aria-pressed={showPipeline} onClick={togglePipeline} />
            <IconButton icon="sliders" label={t('inspector.toggle')} aria-pressed={drawer} onClick={() => setDrawer((d) => !d)} />
          </div>
        </div>
        {handled && <p role="status" className="border-b border-hud-border px-3 py-1 text-sm text-hud-warn">{t('approval.handled')}</p>}
        {editorOpen ? <WorkflowEditor onClose={() => setEditing(false)} /> : <ChatFlow
          messages={chat.conv.messages} live={chat.live} running={chat.live.running} error={chat.live.error} sendError={chat.sendError}
          conversationId={chat.conv.id} meta={chat.meta} onMetaChanged={chat.refreshMeta}
          disabled={!instanceId} readOnlyMode={!canAct} showPipeline={showPipeline}
          onSend={(text) => instanceId && void chat.send(instanceId, text, lang, disabledModules, canAct ? workflowChoice : undefined)} onStop={() => void chat.stop()}
        />}
      </div>
      {memory && <MemoryPanel onClose={() => setMemory(false)} />}
      {drawer && <InspectorDrawer catalog={catalog} disabled={disabledModules} onToggleModule={toggleModule} onSetAll={(on) => setDisabledModules(on ? [] : (catalog?.modules.map((m) => m.id) ?? []))} onChanged={refreshCatalog} onClose={() => setDrawer(false)} />}
    </div>
  );
}
