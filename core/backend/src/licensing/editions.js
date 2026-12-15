export const FEATURES = Object.freeze(['ai-copilot', 'report-builder', 'incident-escalation', 'auto-updater', 'integrations-pro']);
export const TIERS = Object.freeze(['community', 'pro', 'enterprise']);
export const GRACE_DAYS = 14;
export const COMMUNITY_MAX_INSTANCES = 5;
/** Valeurs par défaut du CLI éditeur (la clé signée porte ses propres plafonds). */
export const TIER_DEFAULTS = Object.freeze({
  community: { maxInstances: COMMUNITY_MAX_INSTANCES, features: [] },
  pro: { maxInstances: 25, features: [...FEATURES] },
  enterprise: { maxInstances: -1, features: [...FEATURES] },
});
