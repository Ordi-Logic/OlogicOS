import { apiFetch } from '@ologicos/sdk';

export const MODULE_ID = 'ologicos-copilot';
export const BASE = `/api/modules/${MODULE_ID}`;

export type ToolStatus = 'running' | 'ok' | 'error' | 'rejected';
export interface ToolPart {
  type: 'tool'; id: string; name: string; moduleId: string | null; args: Record<string, unknown>; status: ToolStatus;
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
export interface Specialist { id: string; icon: string; enabled: boolean; moduleIds: string[]; addendum?: string }
export interface QuickPrompt { label: string; text: string }
export interface Msg { role: 'user' | 'assistant'; content: string; parts?: Part[]; status?: string; errorCode?: string }
export interface Approval {
  approvalId: string; callId: string; name: string; moduleId: string | null; destructive: boolean;
  args: Record<string, unknown>; instanceId: string | null; instanceName: string | null; expiresAt: string;
  secretFields?: string[]; secretsCached?: boolean;
}
export interface ConvSummary { id: string; title: string; instanceId: string; status: string; updatedAt: string }
export interface ConvDetail { id: string; title: string; instanceId: string; status: string; messages: Msg[]; running: boolean }
export interface ToolDef {
  name: string; moduleId: string | null; description: string; inputSchema: Record<string, unknown>;
  readOnly: boolean; destructive: boolean; allowed: boolean; deniedBy: string | null;
}
export interface ToolCatalog {
  activeCount: number; policy: { deniedModules: string[]; deniedTools: string[] };
  modules: { id: string; toolCount: number; activeCount: number; denied: boolean }[]; tools: ToolDef[];
}

export const api = {
  conversations: () => apiFetch<{ conversations: ConvSummary[] }>(`${BASE}/conversations`),
  conversation: (id: string) => apiFetch<ConvDetail>(`${BASE}/conversations/${id}`),
  remove: (id: string) => apiFetch(`${BASE}/conversations/${id}`, { method: 'DELETE' }),
  chat: (instanceId: string, body: { message: string; conversationId?: string; language: 'fr' | 'en'; disabledModules?: string[] }) =>
    apiFetch<{ conversationId: string; runId: string; mode: 'full' | 'readonly' }>(`${BASE}/instances/${instanceId}/chat`, { method: 'POST', json: body }),
  cancel: (runId: string) => apiFetch(`${BASE}/runs/${runId}/cancel`, { method: 'POST' }),
  decide: (approvalId: string, verb: 'approve' | 'reject', secrets?: Record<string, string>) => apiFetch(`${BASE}/approvals/${approvalId}/${verb}`, { method: 'POST', ...(secrets ? { json: { secrets } } : {}) }),
  prompts: () => apiFetch<{ items: QuickPrompt[] | null }>(`${BASE}/prompts`),
  setPrompts: (items: QuickPrompt[] | null) => apiFetch(`${BASE}/prompts`, { method: 'PUT', json: { items } }),
  tools: () => apiFetch<ToolCatalog>(`${BASE}/tools`),
  specialists: () => apiFetch<{ specialists: Specialist[] }>(`${BASE}/specialists`),
  setSpecialists: (items: Record<string, { enabled?: boolean; addendum?: string }>) => apiFetch(`${BASE}/specialists`, { method: 'PUT', json: { items } }),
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
