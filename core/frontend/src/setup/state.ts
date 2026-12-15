export interface WizardInstance { ip: string; moduleId: string; name: string; config: Record<string, unknown> }
export interface WizardState {
  language: 'fr' | 'en'; organizationName: string; deploymentProfile: 'homelab' | 'smb' | 'msp'; timezone: string;
  admin: { displayName: string; email: string; password: string; confirm: string };
  keyAck: boolean;
  instances: WizardInstance[];
  notification: { driver: '' | 'discord' | 'smtp'; config: Record<string, string> };
  ai: null | { providerType: 'ollama' | 'openai-compatible' | 'anthropic'; baseUrl: string; modelName: string; apiKey: string };
}
export const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Corps de POST /complete : l'IA devient une instance du module Co-Pilote ; les champs vides sont omis. */
export function buildPayload(s: WizardState) {
  const instances = s.instances.map((i) => ({ moduleId: i.moduleId, name: i.name, config: i.config }));
  if (s.ai) {
    instances.push({ moduleId: 'ologicos-copilot', name: 'Co-Pilote', config: {
      providerType: s.ai.providerType, baseUrl: s.ai.baseUrl, modelName: s.ai.modelName, ...(s.ai.apiKey ? { apiKey: s.ai.apiKey } : {}),
    } });
  }
  const cfg = Object.fromEntries(Object.entries(s.notification.config).filter(([, v]) => v !== '').map(([k, v]) => [k, k === 'port' ? Number(v) : v]));
  return {
    organizationName: s.organizationName.trim(), language: s.language, deploymentProfile: s.deploymentProfile, timezone: s.timezone,
    admin: { displayName: s.admin.displayName.trim(), email: s.admin.email.trim(), password: s.admin.password },
    instances,
    ...(s.notification.driver ? { notification: { driver: s.notification.driver, config: cfg } } : {}),
  };
}
