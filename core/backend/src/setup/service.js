import Ajv from 'ajv';
import { hashPassword } from '../auth/password.js';
import { checkPassword } from '../auth/policy.js';
import { PROFILES, PROFILE_IDS } from './profiles.js';

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const TIMEZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['organizationName', 'language', 'deploymentProfile', 'admin'],
  properties: {
    organizationName: { type: 'string', minLength: 1, maxLength: 80 },
    language: { enum: ['fr', 'en'] },
    deploymentProfile: { enum: PROFILE_IDS },
    timezone: { type: 'string', maxLength: 64 },
    licenseKey: { type: 'string', minLength: 1, maxLength: 4096 },
    admin: { type: 'object', additionalProperties: false, required: ['displayName', 'email', 'password'], properties: {
      displayName: { type: 'string', minLength: 1, maxLength: 80 }, email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 512 },
    } },
    instances: { type: 'array', maxItems: 50, items: { type: 'object', additionalProperties: false, required: ['moduleId', 'name'], properties: {
      moduleId: { type: 'string', pattern: '^[a-z0-9-]{2,64}$' }, name: { type: 'string', minLength: 1, maxLength: 80 }, config: { type: 'object' },
    } } },
    notification: { type: 'object', additionalProperties: false, required: ['driver', 'config'], properties: {
      driver: { enum: ['discord', 'smtp'] }, name: { type: 'string', minLength: 1, maxLength: 80 }, config: { type: 'object' },
    } },
  },
};

const fail = (status, code, details) => Object.assign(new Error(code), { statusCode: status, code, details });

/**
 * Initialisation atomique (au sens « tout ou rien ») : MongoDB autonome n'offre pas de transactions, on enchaîne donc
 * des étapes compensables. Au moindre échec, tout ce qui a été créé est supprimé et le verrou relâché.
 * Ne retourne jamais ni mot de passe, ni secret.
 */
export function createSetupService({ users, setupRepo, settings, instances, integrations, registry, license = null, log = console }) {
  const validate = new Ajv({ allErrors: true, strict: false }).compile(SCHEMA);

  async function isInitialized() {
    const s = await setupRepo.get();
    return s?.setupCompleted === true && (await users.countActiveAdmins()) > 0;
  }

  /** Migration : une installation existante (admin déjà créé, p. ex. via ADMIN_EMAIL) ne doit jamais voir l'assistant. */
  async function markLegacyInstallComplete() {
    const s = await setupRepo.get();
    if (s?.setupCompleted !== true && (await users.countActiveAdmins()) > 0) { await setupRepo.markCompleted(); return true; }
    return false;
  }

  async function complete(input) {
    if (!validate(input)) throw fail(400, 'invalid_payload', validate.errors.map((e) => `${e.instancePath || '/'} ${e.message}`));
    const { organizationName, language, deploymentProfile, admin } = input;
    const timezone = input.timezone ?? 'UTC';
    if (!TIMEZONES.has(timezone)) throw fail(400, 'invalid_timezone');
    if (!EMAIL.test(admin.email)) throw fail(400, 'invalid_email');
    const pw = checkPassword(admin.password, settings.get().security.passwordPolicy);
    if (pw.length) throw fail(400, 'weak_password', pw);
    const names = new Set();
    for (const i of input.instances ?? []) {
      if (registry && registry.get(i.moduleId)?.status !== 'loaded') throw fail(400, 'unknown_module', [i.moduleId]);
      const key = `${i.moduleId}:${i.name}`;
      if (names.has(key)) throw fail(400, 'duplicate_instance', [i.name]);
      names.add(key);
    }
    // Clé refusée avant toute écriture (LicenseError : code générique, jamais la clé).
    const { licenseKey } = input;
    if (licenseKey) {
      if (!license) throw fail(400, 'license_unavailable');
      license.inspect(licenseKey);
    }

    if (!(await setupRepo.acquireLock())) throw fail(403, 'setup_locked');
    const undo = [];
    try {
      const user = await users.create({ email: admin.email, passwordHash: await hashPassword(admin.password), role: 'admin', locale: language, displayName: admin.displayName.trim() })
        .catch((e) => { throw e?.code === 11000 ? fail(409, 'email_taken') : e; });
      undo.push(() => users.remove(user._id));

      const preset = PROFILES[deploymentProfile].settings;
      await settings.patch({ ...preset, general: { ...preset.general, instanceName: organizationName.trim(), timezone, defaultLanguage: language, deploymentProfile } });
      undo.push(() => settings.patch({ general: { instanceName: null, timezone: null, defaultLanguage: null, deploymentProfile: null, metricsRetentionDays: null, eventsRetentionDays: null }, scheduler: { maxConcurrentJobs: null } }));

      // Avant les instances : leur quota dépend de l'édition.
      let activated = null;
      if (licenseKey) {
        const st = await license.activate(licenseKey, user);
        undo.push(() => license.deactivate());
        activated = { licenseId: st.licenseId, tier: st.licensedTier, state: st.state };
      }

      const created = [];
      for (const i of input.instances ?? []) {
        let inst;
        try { inst = await instances.create(i.moduleId, { name: i.name, config: i.config ?? {} }, user); }
        catch (e) {
          if (e.code === 'LICENSE_INSTANCE_LIMIT_REACHED') throw fail(402, e.code);
          throw Object.assign(fail(e.statusCode === 400 || e.statusCode === 409 ? e.statusCode : 500, 'instance_invalid', [`${i.moduleId}/${i.name}`, ...(e.details ?? [])]));
        }
        undo.push(() => instances.remove(inst.id ?? String(inst._id)));
        created.push({ moduleId: i.moduleId, name: i.name });
      }

      let notification = null;
      if (input.notification) {
        if (!integrations) throw fail(400, 'integrations_unavailable');
        try {
          const n = input.notification;
          const doc = await integrations.create({ driver: n.driver, name: n.name ?? (n.driver === 'smtp' ? 'SMTP' : 'Discord'), config: n.config }, user);
          undo.push(() => integrations.remove(doc.id ?? doc._id));
          notification = n.driver;
        } catch (e) { throw fail(e.statusCode === 400 || e.statusCode === 409 ? e.statusCode : 500, 'notification_invalid', e.details ?? []); }
      }

      await setupRepo.markCompleted();
      return { user, summary: { instances: created, notification, deploymentProfile }, license: activated };
    } catch (e) {
      for (const fn of undo.reverse()) { try { await fn(); } catch (err) { log.error?.({ err: err.message }, 'Annulation de l\'initialisation incomplète'); } }
      await setupRepo.releaseLock().catch(() => {});
      throw e.statusCode ? e : fail(500, 'setup_failed');
    }
  }

  return { isInitialized, markLegacyInstallComplete, complete };
}
