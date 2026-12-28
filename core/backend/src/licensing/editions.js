export const FEATURES = Object.freeze(['ai-copilot', 'report-builder', 'incident-escalation', 'auto-updater', 'integrations-pro', 'satellites', 'cluster', 'external-auth', 'ldap-server', 'sso-provider']);
/** Fonctionnalités réservées à l'édition enterprise : ignorées dans toute clé d'un autre palier. */
export const ENTERPRISE_ONLY = Object.freeze(['satellites', 'cluster', 'external-auth', 'ldap-server', 'sso-provider']);
export const TIERS = Object.freeze(['community', 'pro', 'enterprise']);
export const GRACE_DAYS = 14;
export const COMMUNITY_MAX_INSTANCES = 5;
/** Valeurs par défaut du CLI éditeur (la clé signée porte ses propres plafonds). */
export const TIER_DEFAULTS = Object.freeze({
  community: { maxInstances: COMMUNITY_MAX_INSTANCES, features: [] },
  pro: { maxInstances: 25, features: FEATURES.filter((f) => !ENTERPRISE_ONLY.includes(f)) },
  enterprise: { maxInstances: -1, features: [...FEATURES] },
});
