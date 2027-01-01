import Ajv from 'ajv';
import { DEFAULT_PASSWORD_POLICY } from '../auth/policy.js';

export const MASK = '********';
const CHANNELS = ['discord', 'slack', 'gotify', 'ntfy', 'voipms'];
const int = (min, max) => ({ type: 'integer', minimum: min, maximum: max });
export const REPO_PATTERN = '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$';
const TIMEZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

const SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    general: { type: 'object', additionalProperties: false, properties: {
      instanceName: { type: 'string', minLength: 1, maxLength: 80 }, timezone: { type: 'string', maxLength: 64 },
      defaultLanguage: { enum: ['fr', 'en'] }, publicUrl: { type: 'string', maxLength: 2048 }, deploymentProfile: { enum: ['homelab', 'smb', 'msp'] }, metricsRetentionDays: int(1, 365), eventsRetentionDays: int(1, 365),
    } },
    scheduler: { type: 'object', additionalProperties: false, properties: {
      maxConcurrentJobs: int(1, 64), defaultRequestTimeoutMs: int(1000, 120_000), jobTimeoutMs: int(1000, 600_000),
      breakerEnabled: { type: 'boolean' }, breakerFailures: int(1, 20),
      protocolLimits: { type: 'object', additionalProperties: false, properties: { ssh: int(1, 64), snmp: int(1, 64), http: int(1, 64), db: int(1, 64) } },
    } },
    security: { type: 'object', additionalProperties: false, properties: {
      sessionDurationHours: int(1, 720), auditRetentionDays: int(1, 3650),
      trustedDeviceDays: { enum: [0, 7, 14, 30, 90] }, maxIdleMinutes: int(0, 240), require2faForAdmins: { type: 'boolean' }, requireTotpForVaultReveal: { type: 'boolean' }, allowBrowserExtension: { type: 'boolean' },
      passwordPolicy: { type: 'object', additionalProperties: false, properties: {
        minLength: int(8, 128), requireMixedCase: { type: 'boolean' }, requireDigit: { type: 'boolean' }, requireSymbol: { type: 'boolean' },
      } },
    } },
    duo: { type: 'object', additionalProperties: false, properties: {
      enabled: { type: 'boolean' }, apiHost: { type: 'string', maxLength: 100 }, ikey: { type: 'string', maxLength: 64 }, skey: { type: 'string', maxLength: 128 },
    } },
    ai: { type: 'object', additionalProperties: false, properties: { confirmDestructiveTools: { type: 'boolean' } } },
    https: { type: 'object', additionalProperties: false, properties: { certificateId: { type: 'string', maxLength: 64 } } },
    modules: { type: 'object', additionalProperties: false, properties: {
      hidden: { type: 'array', maxItems: 500, uniqueItems: true, items: { type: 'string', maxLength: 80, pattern: '^[a-z0-9][a-z0-9_-]*$' } },
    } },
    notifications: { type: 'object', additionalProperties: false, properties: {
      enabled: { type: 'boolean' }, channel: { enum: CHANNELS }, url: { type: 'string', maxLength: 2048 },
      minSeverity: { enum: ['warning', 'error', 'critical'] },
      voipmsInstanceId: { type: 'string', maxLength: 40 }, smsTo: { type: 'string', pattern: '^[0-9+() -]{6,20}$' },
    } },
    updater: { type: 'object', additionalProperties: false, properties: {
      enabled: { type: 'boolean' }, githubRepo: { type: 'string', pattern: REPO_PATTERN, maxLength: 140 },
      githubToken: { type: 'string', maxLength: 255 },
      releaseChannel: { enum: ['stable', 'prerelease'] }, checkIntervalHours: int(1, 168),
      updateMode: { enum: ['manual', 'auto-patch', 'auto-minor', 'auto-all'] },
      maintenanceWindow: { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' }, startHour: int(0, 23), endHour: int(0, 23) } },
      backupBeforeUpdate: { type: 'boolean' }, cascadeSatellites: { type: 'boolean' },
    } },
    backup: { type: 'object', additionalProperties: false, properties: {
      enabled: { type: 'boolean' }, destination: { type: 'string', maxLength: 200 },
      // Dossier relatif dans la destination : segments simples, ni « . » ni « .. ».
      folder: { type: 'string', maxLength: 200, pattern: '^$|^[A-Za-z0-9_-][A-Za-z0-9_. -]*(/[A-Za-z0-9_-][A-Za-z0-9_. -]*)*$' },
      intervalHours: int(1, 720), retention: int(1, 100), passphrase: { type: 'string', maxLength: 256 },
    } },
  },
};

/** Valeurs par défaut = variables d'environnement (repli quand rien n'est surchargé en base). */
export function defaultsFrom(config) {
  return {
    general: { instanceName: config.appName, timezone: 'America/Toronto', defaultLanguage: 'fr', publicUrl: '', deploymentProfile: 'homelab', metricsRetentionDays: config.metricsTtlDays, eventsRetentionDays: config.eventsTtlDays },
    scheduler: { maxConcurrentJobs: config.maxConcurrentJobs, defaultRequestTimeoutMs: config.restDefaultTimeoutMs, jobTimeoutMs: config.jobTimeoutMs, breakerEnabled: true, breakerFailures: config.breakerFailures, protocolLimits: { ...config.protocolLimits } },
    security: { sessionDurationHours: config.refreshTtlDays * 24, auditRetentionDays: 90, trustedDeviceDays: 30, maxIdleMinutes: 0, require2faForAdmins: false, requireTotpForVaultReveal: false, allowBrowserExtension: false, allowPublicSignup: false, passwordPolicy: { ...DEFAULT_PASSWORD_POLICY } },
    duo: { enabled: false, apiHost: '', ikey: '' },
    ai: { confirmDestructiveTools: true },
    https: { certificateId: '' },
    modules: { hidden: [] },
    notifications: { enabled: false, channel: 'discord', minSeverity: 'critical', voipmsInstanceId: '', smsTo: '' },
    updater: { enabled: true, githubRepo: 'Ordi-Logic/OlogicOS', releaseChannel: 'stable', checkIntervalHours: 6, updateMode: 'manual', maintenanceWindow: { enabled: true, startHour: 2, endHour: 5 }, backupBeforeUpdate: true, cascadeSatellites: false },
    backup: { enabled: false, destination: '', folder: 'ologicos-backups', intervalHours: 24, retention: 14 },
  };
}

/** Refuse les cibles dangereuses pour un webhook (SSRF) : schéma http(s), pas d'identifiants, pas de lien-local/métadonnées. */
export function validateWebhookUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return 'url_invalid'; }
  if (!['http:', 'https:'].includes(u.protocol)) return 'url_scheme';
  if (u.username || u.password) return 'url_credentials';
  const h = u.hostname.toLowerCase();
  if (/^169\.254\./.test(h) || h === '0.0.0.0' || h === '[::]' || h.startsWith('[fe80') || h === 'metadata.google.internal') return 'url_forbidden';
  return null;
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const merge = (base, over) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) out[k] = isObj(v) && isObj(base?.[k]) ? merge(base[k], v) : v;
  return out;
};

/**
 * Service de paramètres dynamiques. `get()` = défauts (env) ⊕ surcharges en base, synchrone (lu à chaud par les consommateurs).
 * L'URL de notification contient un secret : chiffrée AES-256-GCM, masquée en lecture, abandonnée si le canal change.
 */
export function createSettingsService({ repo, crypto, config, log = console }) {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(SCHEMA);
  const defaults = defaultsFrom(config);
  let doc = { rev: 0, values: {}, secrets: {} };
  let merged = defaults;
  const listeners = new Set();
  const aad = 'system:notifications:url';
  const tokenAad = 'system:updater:githubToken';
  const duoAad = 'system:duo:skey';
  const backupAad = 'system:backup:passphrase';

  const recompute = () => { merged = merge(defaults, doc.values); };
  const bad = (code, details) => Object.assign(new Error(code), { statusCode: 400, code, details });

  return {
    async load() { doc = (await repo.get()) ?? { rev: 0, values: {}, secrets: {} }; doc.values ??= {}; doc.secrets ??= {}; recompute(); return merged; },
    /** Valeurs effectives (sans secret). */
    get: () => merged,
    /** Vue API : secrets masqués, avec l'origine (défaut / surchargé) de chaque valeur pour l'UI. */
    view() {
      const v = structuredClone(merged);
      v.notifications.url = doc.secrets.notificationUrl ? MASK : '';
      v.updater.githubToken = doc.secrets.githubToken ? MASK : '';
      v.duo.skey = doc.secrets.duoSkey ? MASK : '';
      v.backup.passphrase = doc.secrets.backupPassphrase ? MASK : '';
      return { settings: v, overrides: doc.values, defaults, rev: doc.rev, updatedAt: doc.updatedAt ?? null };
    },
    getNotificationUrl() { return doc.secrets.notificationUrl ? crypto.decrypt(doc.secrets.notificationUrl, aad) : null; },
    /** Jeton GitHub déchiffré (usage backend uniquement, jamais exposé par l'API). */
    getGithubToken() { return doc.secrets.githubToken ? crypto.decrypt(doc.secrets.githubToken, tokenAad) : null; },
    /** Phrase de passe des sauvegardes planifiées (usage backend uniquement). */
    getBackupPassphrase() { return doc.secrets.backupPassphrase ? crypto.decrypt(doc.secrets.backupPassphrase, backupAad) : null; },
    /** Config Duo déchiffrée (usage backend uniquement, jamais exposée par l'API) ; null si incomplète. */
    getDuoConfig() {
      const d = merged.duo;
      if (!d?.apiHost || !d.ikey || !doc.secrets.duoSkey) return null;
      return { enabled: d.enabled === true, apiHost: d.apiHost, ikey: d.ikey, skey: crypto.decrypt(doc.secrets.duoSkey, duoAad) };
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /**
     * Applique un patch partiel `{section: {clé: valeur|null}}` (null = retour à la valeur d'environnement).
     * Retourne `{ changed: [sections], view }`. Lève une erreur 400 (`code`, `details`) si invalide.
     */
    async patch(input) {
      const set = structuredClone(input ?? {});
      const nulls = [];
      for (const [sec, obj] of Object.entries(set)) {
        if (!isObj(obj)) continue;
        for (const [k, val] of Object.entries(obj)) if (val === null) { nulls.push([sec, k]); delete obj[k]; }
      }
      if (!validate(set)) throw bad('invalid_settings', validate.errors.map((e) => `${e.instancePath || '/'} ${e.message}`));
      const n = set.notifications;
      if (set.general?.timezone && !TIMEZONES.has(set.general.timezone)) throw bad('invalid_timezone');
      // Base des liens envoyés par courriel (réinitialisation de mot de passe).
      if (set.general?.publicUrl) {
        const err = validateWebhookUrl(set.general.publicUrl);
        if (err) throw bad(err);
        const url = new URL(set.general.publicUrl);
        if (url.search || url.hash) throw bad('url_invalid');
      }

      const next = structuredClone(doc);
      const secrets = { ...next.secrets };
      const prevChannel = merged.notifications.channel;
      if (n) {
        const { url, ...rest } = n;
        if (rest.channel && rest.channel !== prevChannel) delete secrets.notificationUrl; // cible changée : l'ancien secret n'est jamais réutilisé
        if (url !== undefined && url !== MASK) {
          if (url === '') delete secrets.notificationUrl;
          else { const err = validateWebhookUrl(url); if (err) throw bad(err); secrets.notificationUrl = crypto.encrypt(url, aad); }
        } else if (url === MASK && rest.channel && rest.channel !== prevChannel) throw bad('url_required');
        set.notifications = rest;
      }
      const u = set.updater;
      const prevRepo = merged.updater.githubRepo;
      if (nulls.some(([s, k]) => s === 'updater' && k === 'githubToken')) delete secrets.githubToken;
      if (u) {
        const { githubToken, ...rest } = u;
        if (rest.githubRepo && rest.githubRepo !== prevRepo) delete secrets.githubToken; // cible changée : l'ancien jeton n'est jamais réutilisé
        if (githubToken !== undefined && githubToken !== MASK) {
          if (githubToken === '') delete secrets.githubToken;
          else secrets.githubToken = crypto.encrypt(githubToken, tokenAad);
        }
        set.updater = rest;
      }
      const dd = set.duo;
      if (nulls.some(([s, k]) => s === 'duo' && k === 'skey')) delete secrets.duoSkey;
      if (dd) {
        const { skey, ...rest } = dd;
        if (rest.apiHost !== undefined && !/^api-[a-z0-9]+\.(duosecurity|duofederal)\.com$/.test(rest.apiHost) && rest.apiHost !== '') throw bad('duo_host_invalid');
        // Hôte ou ikey modifié : l'ancienne skey n'est jamais réutilisée.
        if ((rest.apiHost !== undefined && rest.apiHost !== merged.duo.apiHost) || (rest.ikey !== undefined && rest.ikey !== merged.duo.ikey)) delete secrets.duoSkey;
        if (skey !== undefined && skey !== MASK) {
          if (skey === '') delete secrets.duoSkey;
          else secrets.duoSkey = crypto.encrypt(skey, duoAad);
        }
        set.duo = rest;
      }
      const bk = set.backup;
      if (nulls.some(([s, k]) => s === 'backup' && k === 'passphrase')) delete secrets.backupPassphrase;
      if (bk) {
        const { passphrase, ...rest } = bk;
        if (passphrase !== undefined && passphrase !== MASK) {
          if (passphrase === '') delete secrets.backupPassphrase;
          else if (passphrase.length < 12) throw bad('backup_passphrase_weak');
          else secrets.backupPassphrase = crypto.encrypt(passphrase, backupAad);
        }
        set.backup = rest;
      }
      for (const [sec, obj] of Object.entries(set)) next.values[sec] = merge(next.values[sec] ?? {}, obj);
      for (const [sec, k] of nulls) { if (next.values[sec]) delete next.values[sec][k]; }
      for (const sec of Object.keys(next.values)) if (!Object.keys(next.values[sec]).length) delete next.values[sec];
      next.secrets = secrets;

      // Cohérence : un canal activé doit avoir une destination.
      const eff = merge(defaults, next.values).notifications;
      if (eff.enabled && eff.channel !== 'voipms' && !secrets.notificationUrl) throw bad('url_required');
      const effBackup = merge(defaults, next.values).backup;
      if (effBackup.enabled && !(effBackup.destination && secrets.backupPassphrase)) throw bad('backup_config_required');
      const effDuo = merge(defaults, next.values).duo;
      if (effDuo.enabled && !(effDuo.apiHost && effDuo.ikey && secrets.duoSkey)) throw bad('duo_config_required');
      if (eff.enabled && eff.channel === 'voipms' && !(eff.voipmsInstanceId && eff.smsTo)) throw bad('voipms_target_required');

      const saved = await repo.save({ values: next.values, secrets: next.secrets }, doc.rev);
      if (!saved) throw Object.assign(new Error('conflict'), { statusCode: 409, code: 'settings_conflict' });
      const before = merged;
      doc = { ...saved }; recompute();
      const changed = [...new Set([...Object.keys(set), ...(n ? ['notifications'] : []), ...(u ? ['updater'] : []), ...(dd ? ['duo'] : []), ...(bk ? ['backup'] : []), ...nulls.map(([s]) => s)])];
      for (const fn of listeners) {
        try { await fn(merged, before, changed); } catch (e) { log.error?.({ err: e.message }, 'Application à chaud d\'un réglage en échec'); }
      }
      return { changed, view: this.view() };
    },
  };
}
