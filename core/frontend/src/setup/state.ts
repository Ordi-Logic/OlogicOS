export interface WizardInstance { ip: string; moduleId: string; name: string; config: Record<string, unknown> }
export interface WizardState {
  language: 'fr' | 'en'; organizationName: string; deploymentProfile: 'homelab' | 'smb' | 'msp'; timezone: string;
  admin: { displayName: string; email: string; password: string; confirm: string };
  keyAck: boolean;
  /** Clé facultative et son aperçu une fois vérifiée ; jamais conservés en sessionStorage. */
  licenseKey: string; license: LicenseInfo | null;
  instances: WizardInstance[];
  notification: { driver: '' | 'discord' | 'smtp'; config: Record<string, string> };
  ai: null | { providerType: 'ollama' | 'openai-compatible' | 'anthropic'; baseUrl: string; modelName: string; apiKey: string };
}
export interface LicenseInfo { edition: 'community' | 'pro' | 'enterprise'; licensedTo: string; expiresAt: string | null; maxInstances: number; state: 'active' | 'grace_period' }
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
    ...(s.license ? { licenseKey: s.licenseKey.trim() } : {}),
    ...(s.notification.driver ? { notification: { driver: s.notification.driver, config: cfg } } : {}),
  };
}

/** Saisies conservées pendant le rechargement qui suit l'étape « Modules ». JAMAIS de mot de passe ni de secret d'instance. */
export interface Resume {
  organizationName: string; deploymentProfile: WizardState['deploymentProfile']; timezone: string;
  token: string; step: 'modules' | 'admin'; historyId: string | null;
}
const RESUME_KEY = 'ologicos.setup';
export function loadResume(): Resume | null {
  try { const v = JSON.parse(sessionStorage.getItem(RESUME_KEY) ?? 'null') as Resume | null; return v && typeof v.organizationName === 'string' ? v : null; } catch { return null; }
}
export const saveResume = (r: Resume) => { try { sessionStorage.setItem(RESUME_KEY, JSON.stringify(r)); } catch { /* stockage indisponible : la saisie sera à refaire */ } };
export const clearResume = () => { try { sessionStorage.removeItem(RESUME_KEY); } catch { /* idem */ } };
