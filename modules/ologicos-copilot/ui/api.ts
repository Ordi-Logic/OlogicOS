import { apiFetch } from '@ologicos/sdk';

export const MODULE_ID = 'ologicos-copilot';
export const BASE = `/api/modules/${MODULE_ID}`;

export type ToolStatus = 'running' | 'ok' | 'error' | 'rejected';
export interface ToolPart {
  type: 'tool'; id: string; name: string; moduleId: string | null; args: Record<string, unknown>; status: ToolStatus;
  /** Taille estimée de la réponse lue par le modèle (version compacte, pas `result`). */
  tokens?: number;
  durationMs?: number; result?: string; approval?: { decision: string; by: string | null; at: string };
}
export interface TextPart { type: 'text'; text: string }
export type StepName = 'intent' | 'specialist' | 'synthesis' | 'extend';
/** Étape du pipeline (routage → spécialiste → outils → synthèse), diffusée en direct puis conservée dans le message. */
export interface PipelineStep {
  step: StepName; status: 'running' | 'ok' | 'fallback' | 'error' | 'cancelled'; ts: string; model?: string; durationMs?: number;
  specialistId?: string; tools?: string[]; loaded?: number; sessionTools?: number; recipe?: string | null; total?: number; reasoning?: string; confidence?: number; reason?: string | null; code?: string;
  tokens?: { in: number; out: number; estimated: boolean };
}
export interface PipelinePart { type: 'pipeline'; steps: PipelineStep[] }
export type Part = TextPart | ToolPart | PipelinePart;
export interface SpecialistModel { sameAsMain: boolean; providerType: 'ollama' | 'openai-compatible' | 'anthropic'; baseUrl: string; modelName: string; temperature: number; apiKey?: string }
/** `name` null = spécialiste intégré non renommé (nom traduit `specialists.<id>.name`). Les champs `full` ne sont renvoyés qu'à l'administrateur. */
export interface Specialist {
  id: string; builtin: boolean; icon: string; name: { fr: string; en: string } | null; enabled: boolean; moduleIds: string[]; categories: string[];
  prompt?: string; defaultPrompt?: string | null; toolNames?: string[]; recipeIds?: string[]; customized?: boolean; model?: SpecialistModel | null;
}
export interface RouterConfig {
  routingEnabled: boolean; routingMinConfidence: number; intentSameAsMain: boolean; intentProviderType: 'ollama' | 'openai-compatible' | 'anthropic';
  intentBaseUrl: string; intentApiKey: string; intentModelName: string; intentTemperature: number; intentTimeoutSec: number; routerPrompt: string;
}
export type NodeType = 'input' | 'intent' | 'switch' | 'multiswitch' | 'specialist' | 'tools' | 'clarify' | 'plan' | 'executor' | 'verify' | 'guard' | 'output';
export interface WfNode { id: string; type: NodeType; params: Record<string, unknown>; pos?: { x: number; y: number } }
/** `port` : `then`/`else` (aiguillage), identifiant d'un cas ou `default` (aiguillage multiple). */
export interface WfEdge { from: string; to: string; port?: string }
/** Graphe de raisonnement du Co-Pilote (validé côté serveur : le serveur reste l'autorité). */
export interface Workflow { id: string; name: string; description?: string; nodes: WfNode[]; edges: WfEdge[] }
export interface WorkflowSummary { id: string; name: string; description: string; published: boolean; builtin: boolean; nodeCount: number }
/** Résultat d'une exécution à blanc : routage seul (ni modèle principal, ni outil). */
export interface WorkflowTrace {
  status: 'planned'; routed: boolean; workflowId: string; specialist: string | null; recipe: string | null;
  toolCount: number; tools: string[]; allowedCount: number; steps: PipelineStep[]; durationMs: number; path: string[];
  /** Sortie de chaque bloc parcouru (clé = id du bloc). */
  nodeOutputs?: Record<string, Record<string, unknown>>;
}
export interface EvalCase { id: string; message: string; specialist: string | null; tools: string[]; targets: string[]; action: 'read' | 'change' | null; enabled: boolean }
export interface EvalRun { total: number; run: number; passed: number; results: { id: string; ok: boolean; failures: { check: string; expected?: string | string[]; got?: string | null }[] }[] }
export interface QuickPrompt { label: string; text: string }
export interface Msg { role: 'user' | 'assistant'; content: string; parts?: Part[]; status?: string; errorCode?: string; origin?: 'followup' }
export type Answer = string | number | boolean | string[];
export interface QuestionField { id: string; label: string; type: 'text' | 'number' | 'boolean' | 'choice' | 'multichoice' | 'instance' | 'storage'; required: boolean; options?: string[];
  /** Champs `instance` / `storage` : liste construite par le serveur. */
  items?: { value: string; label: string; hint?: string }[]; multiple?: boolean;
}
export interface Question { questionId: string; callId: string; title: string; fields: QuestionField[]; expiresAt: string }
export interface Task { label: string; status: 'pending' | 'in_progress' | 'done' | 'failed' }
export interface PlannedAction { tool: string; args: Record<string, unknown>; reason: string; instanceName: string | null; destructive: boolean }
export interface Followup { id: string; kind: 'timer' | 'wait'; instruction: string; dueAt: string; tool?: string; actions?: PlannedAction[]; preapproval?: 'approve' | 'ask' | null }
export interface Grant { tool: string; instances: '*' | string[]; expiresAt: string }
export interface Memory { id: string; text: string }
/** État de session d'une conversation, affiché au-dessus de la saisie. */
export interface ConvMeta { tasks: Task[]; followups: Followup[]; grants: Grant[] }
export type GrantScope = 'instance' | 'all';
export interface Approval {
  approvalId: string; callId: string; name: string; moduleId: string | null; destructive: boolean;
  args: Record<string, unknown>; instanceId: string | null; instanceName: string | null; instanceNames?: Record<string, string>; expiresAt: string;
  secretFields?: string[]; secretsCached?: boolean; grantable?: boolean;
}
export interface ConvSummary { id: string; title: string; instanceId: string; status: string; updatedAt: string; attention?: boolean }
export interface ConvDetail extends Partial<ConvMeta> {
  id: string; workflowId?: string | null; title: string; instanceId: string; status: string; messages: Msg[]; running: boolean; runId?: string | null;
  pending?: { approvals: Approval[]; questions: Question[] };
}
export interface ToolDef {
  name: string; moduleId: string | null; description: string; inputSchema: Record<string, unknown>;
  readOnly: boolean; destructive: boolean; allowed: boolean; deniedBy: string | null;
}
export interface ToolCatalog {
  activeCount: number; policy: { deniedModules: string[]; deniedTools: string[] };
  modules: { id: string; toolCount: number; activeCount: number; denied: boolean }[]; tools: ToolDef[];
}

export interface RecipeInfo { id: string; moduleId: string | null; category: string | null; builtin: boolean; custom?: boolean; enabled?: boolean; description: string; triggers: string[]; tools: string[]; steps: string[] }
/** Recette personnalisée (admin) : `id` = slug de stockage ; l'id exposé au routeur est `custom.<slug>`. */
export interface CustomRecipe { id: string; description: string; triggers: string[]; tools: string[]; steps: string[]; enabled: boolean }
export interface ScopeCatalog { recipes: RecipeInfo[]; modules: { id: string; category: string | null }[]; categories: string[] }

export const api = {
  conversations: () => apiFetch<{ conversations: ConvSummary[] }>(`${BASE}/conversations`),
  conversation: (id: string) => apiFetch<ConvDetail>(`${BASE}/conversations/${id}`),
  remove: (id: string) => apiFetch(`${BASE}/conversations/${id}`, { method: 'DELETE' }),
  chat: (instanceId: string, body: { message: string; conversationId?: string; language: 'fr' | 'en'; disabledModules?: string[]; workflowId?: string }) =>
    apiFetch<{ conversationId: string; runId: string; mode: 'full' | 'readonly' }>(`${BASE}/instances/${instanceId}/chat`, { method: 'POST', json: body }),
  cancel: (runId: string) => apiFetch(`${BASE}/runs/${runId}/cancel`, { method: 'POST' }),
  /** Conversation d'une demande en attente (lien d'une notification) ; 404 si traitée ou expirée. */
  approval: (id: string) => apiFetch<{ conversationId: string }>(`${BASE}/approvals/${encodeURIComponent(id)}`),
  decide: (approvalId: string, verb: 'approve' | 'reject', secrets?: Record<string, string>, grant?: GrantScope) => apiFetch(`${BASE}/approvals/${approvalId}/${verb}`, { method: 'POST', ...(secrets ? { json: { secrets } } : grant ? { json: { grant } } : {}) }),
  answer: (questionId: string, body: { answers: Record<string, Answer> } | { skip: true }) => apiFetch(`${BASE}/questions/${questionId}/answer`, { method: 'POST', json: body }),
  revokeGrants: (conversationId: string) => apiFetch(`${BASE}/conversations/${conversationId}/grants`, { method: 'DELETE' }),
  cancelFollowup: (id: string) => apiFetch(`${BASE}/followups/${id}`, { method: 'DELETE' }),
  preapprove: (id: string, decision: 'approve' | 'ask') => apiFetch(`${BASE}/followups/${id}/preapproval`, { method: 'POST', json: { decision } }),
  memories: () => apiFetch<{ items: Memory[] }>(`${BASE}/memories`),
  removeMemory: (id: string) => apiFetch(`${BASE}/memories/${id}`, { method: 'DELETE' }),
  prompts: () => apiFetch<{ items: QuickPrompt[] | null }>(`${BASE}/prompts`),
  setPrompts: (items: QuickPrompt[] | null) => apiFetch(`${BASE}/prompts`, { method: 'PUT', json: { items } }),
  tools: () => apiFetch<ToolCatalog>(`${BASE}/tools`),
  scopeCatalog: () => apiFetch<ScopeCatalog>(`${BASE}/recipes`),
  saveCustomRecipe: (id: string, body: Omit<CustomRecipe, 'id'>) => apiFetch<{ ok: boolean; recipe: CustomRecipe }>(`${BASE}/recipes/custom/${id}`, { method: 'PUT', json: body }),
  deleteCustomRecipe: (id: string) => apiFetch(`${BASE}/recipes/custom/${id}`, { method: 'DELETE' }),
  specialists: () => apiFetch<{ specialists: Specialist[]; max: number }>(`${BASE}/specialists`),
  saveSpecialist: (id: string, body: Partial<Specialist>) => apiFetch<{ ok: boolean; specialist: Specialist }>(`${BASE}/specialists/${id}`, { method: 'PUT', json: body }),
  deleteSpecialist: (id: string) => apiFetch(`${BASE}/specialists/${id}`, { method: 'DELETE' }),
  resetSpecialist: (id: string) => apiFetch(`${BASE}/specialists/${id}/reset`, { method: 'POST', json: {} }),
  resetSpecialists: () => apiFetch(`${BASE}/specialists/reset`, { method: 'POST', json: {} }),
  router: (instanceId?: string) => apiFetch<{ config: RouterConfig; custom: boolean; defaultPrompt: string }>(`${BASE}/router${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`),
  saveRouter: (config: Partial<RouterConfig>) => apiFetch(`${BASE}/router`, { method: 'PUT', json: config }),
  resetRouter: () => apiFetch(`${BASE}/router/reset`, { method: 'POST', json: {} }),
  testRouter: (instanceId: string, config: Partial<RouterConfig>) => apiFetch<{ ok: boolean; reachable: boolean; modelFound: boolean | null; jsonOutput?: boolean | null; code: string | null }>(`${BASE}/test-connection`, { method: 'POST', json: { instanceId, target: 'intent', config } }),
  workflows: () => apiFetch<{ workflows: WorkflowSummary[] }>(`${BASE}/workflows`),
  workflow: (id: string) => apiFetch<{ workflow: Workflow; published: boolean; builtin: boolean }>(`${BASE}/workflows/${id}`),
  saveWorkflow: (id: string, workflow: Workflow, published: boolean) => apiFetch<{ ok: boolean; workflow: Workflow }>(`${BASE}/workflows/${id}`, { method: 'PUT', json: { workflow, published } }),
  testWorkflow: (body: { instanceId: string; message: string; workflow: Workflow; language: 'fr' | 'en' }) => apiFetch<WorkflowTrace>(`${BASE}/workflows/test`, { method: 'POST', json: body }),
  removeWorkflow: (id: string) => apiFetch(`${BASE}/workflows/${id}`, { method: 'DELETE' }),
  evalCases: () => apiFetch<{ cases: EvalCase[]; max: number }>(`${BASE}/eval/cases`),
  saveEvalCase: (id: string, body: Omit<EvalCase, 'id'>) => apiFetch(`${BASE}/eval/cases/${id}`, { method: 'PUT', json: body }),
  deleteEvalCase: (id: string) => apiFetch(`${BASE}/eval/cases/${id}`, { method: 'DELETE' }),
  runEval: (instanceId: string, language: 'fr' | 'en') => apiFetch<EvalRun>(`${BASE}/eval/run`, { method: 'POST', json: { instanceId, language } }),
  metrics: () => apiFetch<{ days: number; totals: Record<string, number> }>(`${BASE}/metrics`),
  flag: (conversationId: string) => apiFetch(`${BASE}/conversations/${conversationId}/flag`, { method: 'POST' }),
  setPolicy: (p: { deniedModules: string[]; deniedTools: string[] }) => apiFetch(`${BASE}/tools/policy`, { method: 'PUT', json: p }),
  testTool: (name: string, args: Record<string, unknown>, confirm: boolean) =>
    apiFetch<{ isError: boolean; result?: string; message?: string; durationMs: number }>(`${BASE}/tools/${name}/test`, { method: 'POST', json: { args, confirm } }),
};

export const langOf = (l: string): 'fr' | 'en' => (l.startsWith('en') ? 'en' : 'fr');

/** JSON lisible : réindente si la chaîne est du JSON, sinon la rend telle quelle. */
export function pretty(v: unknown): string {
  if (typeof v === 'string') { try { return JSON.stringify(JSON.parse(v), null, 2); } catch { return v; } }
  return JSON.stringify(v, null, 2);
}
