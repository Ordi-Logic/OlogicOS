import { MASK } from '../crypto/index.js';
import { DRIVERS, CATEGORIES, validateDriverConfig, crossValidate, secretKeys, targetKeys } from './schema.js';
import { DRIVER_LOADERS } from './drivers/index.js';
import { IntegrationError, toIntegrationError } from './errors.js';
import { normalizeMessage } from './drivers/severity.js';
import { renderHud } from './drivers/template-hud.js';
import { streamToBuffer } from './drivers/storage-common.js';

const httpError = (statusCode, code, details) => Object.assign(new Error(code), { statusCode, code, details });
const aadOf = (id, key) => `integration:${id}:${key}`;
const SLUG = /^[a-z0-9][a-z0-9-]{1,59}$/;
export const slugify = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'integration';
const FAIL_COOLDOWN_MS = 5 * 60_000;

/**
 * Service des IntegrationInstance : CRUD chiffré (AES-256-GCM, AAD = instance+champ), défaut par catégorie,
 * duplication, test réel, et exécution des opérations via un cache de pilotes (pool) invalidé à chaque modification.
 */
export function createIntegrationsService({ repo, crypto, pool, deps = {}, bus = null, log = console, now = () => new Date() }) {
  const failedAt = new Map(); // instanceId → dernier horodatage d'échec (anti-tempête + détection de récupération)
  const hasSecret = (doc, k) => !!doc?.secrets?.[k];

  function toPublic(doc) {
    const config = { ...doc.config };
    for (const k of Object.keys(doc.secrets ?? {})) config[k] = MASK;
    return {
      id: doc._id, name: doc.name, category: doc.category, driver: doc.driver, isDefault: !!doc.isDefault, enabled: doc.enabled !== false,
      config, lastTest: doc.lastTest ?? null, createdAt: doc.createdAt, updatedAt: doc.updatedAt,
    };
  }
  /** Vue minimale pour les sélecteurs (aucune config). */
  const toOption = (doc) => ({ id: doc._id, name: doc.name, category: doc.category, driver: doc.driver, isDefault: !!doc.isDefault, enabled: doc.enabled !== false });

  function decryptAll(doc) {
    const out = { ...doc.config };
    for (const [k, payload] of Object.entries(doc.secrets ?? {})) out[k] = crypto.decrypt(payload, aadOf(doc._id, k));
    return out;
  }
  const encryptAll = (id, secrets) => Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, crypto.encrypt(v, aadOf(id, k))]));

  const checkName = (name) => {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) throw httpError(400, 'invalid_name');
    return name.trim();
  };
  async function uniqueName(base) {
    let name = base; let i = 1;
    while (await repo.findByName(name)) { i++; name = `${base.slice(0, 94)} ${i}`; }
    return name;
  }
  async function uniqueId(base) {
    let id = base; let i = 1;
    while (await repo.findById(id)) { i++; id = `${base.slice(0, 55)}-${i}`; }
    return id;
  }
  async function getRaw(id) {
    const d = await repo.findById(id);
    if (!d) throw httpError(404, 'not_found');
    return d;
  }
  async function promoteIfNone(category) {
    const list = await repo.list({ category });
    if (list.some((d) => d.isDefault)) return;
    const next = list.filter((d) => d.enabled !== false).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))[0];
    if (next) await setDefaultRaw(next);
  }
  async function setDefaultRaw(doc) {
    await repo.clearDefault(doc.category, doc._id);
    await repo.update(doc._id, { set: { isDefault: true } });
  }

  async function create(body = {}, user) {
    const driver = body.driver;
    if (!DRIVERS[driver]) throw httpError(400, 'invalid_driver');
    const category = DRIVERS[driver].category;
    if (body.category !== undefined && body.category !== category) throw httpError(400, 'invalid_category');
    const name = checkName(body.name);
    if (await repo.findByName(name)) throw httpError(409, 'name_taken');
    const { config, secrets, errors } = validateDriverConfig(driver, body.config ?? {});
    const cross = errors.length ? [] : crossValidate(driver, { ...config, ...secrets });
    if (errors.length || cross.length) throw httpError(400, 'invalid_config', [...errors, ...cross]);
    if (body.id !== undefined && !SLUG.test(body.id)) throw httpError(400, 'invalid_id');
    const id = body.id ?? await uniqueId(slugify(name));
    if (body.id && await repo.findById(id)) throw httpError(409, 'id_taken');
    const ts = now();
    const doc = {
      _id: id, name, category, driver, isDefault: false, enabled: body.enabled !== false, config, secrets: encryptAll(id, secrets),
      lastTest: null, createdBy: user ? String(user._id) : null, createdAt: ts, updatedAt: ts,
    };
    try { await repo.insert(doc); } catch (e) { throw e.code === 11000 ? httpError(409, 'name_taken') : e; }
    const first = !(await repo.list({ category })).some((d) => d._id !== id && d.isDefault);
    if (body.isDefault === true || first) await setDefaultRaw(doc);
    return toPublic(await repo.findById(id));
  }

  async function update(id, patch = {}) {
    const doc = await getRaw(id);
    const set = { updatedAt: now() }; const unset = {};
    if (patch.category !== undefined && patch.category !== doc.category) throw httpError(400, 'invalid_category');
    if (patch.driver !== undefined && patch.driver !== doc.driver) throw httpError(400, 'invalid_driver');
    if (patch.name !== undefined) {
      const name = checkName(patch.name);
      const other = await repo.findByName(name);
      if (other && other._id !== doc._id) throw httpError(409, 'name_taken');
      set.name = name;
    }
    if (patch.isDefault === false && doc.isDefault) throw httpError(400, 'default_required'); // on change de défaut en en désignant un autre
    if (patch.isDefault === true && (patch.enabled === false || doc.enabled === false) ) throw httpError(409, 'disabled');
    if (patch.enabled !== undefined) { if (typeof patch.enabled !== 'boolean') throw httpError(400, 'invalid_enabled'); set.enabled = patch.enabled; }
    if (patch.config !== undefined) {
      const existing = Object.keys(doc.secrets ?? {});
      // La cible a-t-elle changé ? Alors les secrets non re-saisis ne sont JAMAIS réutilisés vers cette nouvelle cible.
      const changed = targetKeys(doc.driver).some((k) => patch.config[k] !== undefined && patch.config[k] !== MASK && DRIVERS[doc.driver].fields.find((f) => f.key === k).type !== 'secret' && patch.config[k] !== doc.config[k]);
      const kept = changed ? [] : existing;
      const { config, secrets, clear, errors } = validateDriverConfig(doc.driver, patch.config, { partial: true, existingSecrets: kept });
      const merged = { ...doc.config, ...config, ...secrets };
      const secretsAfter = new Set([...kept.filter((k) => !clear.includes(k)), ...Object.keys(secrets)]);
      const requiredMissing = DRIVERS[doc.driver].fields.filter((f) => f.type === 'secret' && f.required && !secretsAfter.has(f.key)).map((f) => `${f.key}: required`);
      const cross = errors.length ? [] : crossValidate(doc.driver, merged, { hasSecret: (k) => secretsAfter.has(k) });
      if (errors.length || cross.length || requiredMissing.length) throw httpError(400, 'invalid_config', [...errors, ...cross, ...requiredMissing]);
      for (const [k, v] of Object.entries(config)) set[`config.${k}`] = v;
      for (const [k, v] of Object.entries(encryptAll(doc._id, secrets))) set[`secrets.${k}`] = v;
      for (const k of existing.filter((k) => clear.includes(k) || (changed && !(k in secrets)))) unset[`secrets.${k}`] = '';
    }
    const updated = await repo.update(doc._id, { set, unset });
    if (patch.isDefault === true) await setDefaultRaw(updated);
    await pool.invalidate(doc._id);
    return toPublic(await repo.findById(doc._id));
  }

  async function remove(id) {
    const doc = await getRaw(id);
    await repo.delete(doc._id);
    await pool.invalidate(doc._id);
    failedAt.delete(doc._id);
    if (doc.isDefault) await promoteIfNone(doc.category);
  }

  async function duplicate(id) {
    const src = await getRaw(id);
    const name = await uniqueName(`${src.name} (copie)`.slice(0, 100));
    const newId = await uniqueId(slugify(name));
    const secrets = Object.fromEntries(Object.keys(src.secrets ?? {}).map((k) => [k, crypto.decrypt(src.secrets[k], aadOf(src._id, k))]));
    const ts = now();
    // Désactivée par défaut : une copie ne doit pas envoyer à la place de l'original avant d'avoir été relue.
    await repo.insert({ _id: newId, name, category: src.category, driver: src.driver, isDefault: false, enabled: false, config: structuredClone(src.config), secrets: encryptAll(newId, secrets), lastTest: null, createdAt: ts, updatedAt: ts });
    return toPublic(await repo.findById(newId));
  }

  async function setDefault(id) {
    const doc = await getRaw(id);
    if (doc.enabled === false) throw httpError(409, 'disabled');
    await setDefaultRaw(doc);
    return toPublic(await repo.findById(id));
  }

  /** Résout l'instance cible (id explicite ou défaut de la catégorie) et la vérifie. Erreurs → IntegrationError. */
  async function resolve(category, instanceId) {
    let doc;
    if (instanceId) {
      doc = await repo.findById(String(instanceId));
      if (!doc) throw new IntegrationError('NOT_FOUND');
      if (category && doc.category !== category) throw new IntegrationError('INVALID_CATEGORY');
    } else {
      doc = (await repo.list({ category })).find((d) => d.isDefault);
      if (!doc) throw new IntegrationError('NOT_CONFIGURED');
    }
    if (doc.enabled === false) throw new IntegrationError('DISABLED');
    return doc;
  }

  async function driverFor(doc, extra = {}) {
    return pool.get(doc._id, `${new Date(doc.updatedAt).getTime()}`, async () => {
      const mod = await DRIVER_LOADERS[doc.driver]();
      return mod.create(decryptAll(doc), { ...deps, instanceId: doc._id, ...extra });
    });
  }

  /** Exécute `fn(driver)` en journalisant échec/récupération (événements sans secret, anti-tempête 5 min). */
  async function run(doc, fn) {
    try {
      const drv = await driverFor(doc);
      const r = await fn(drv);
      if (failedAt.has(doc._id)) { failedAt.delete(doc._id); bus?.emit({ type: 'core.integration.recovered', severity: 'info', persist: true, payload: { integrationId: doc._id, driver: doc.driver } }); }
      return r;
    } catch (e) {
      const err = toIntegrationError(e);
      const last = failedAt.get(doc._id);
      if (!last || Date.now() - last > FAIL_COOLDOWN_MS) {
        failedAt.set(doc._id, Date.now());
        bus?.emit({ type: 'core.integration.failed', severity: 'warning', persist: true, payload: { integrationId: doc._id, driver: doc.driver, code: err.code } });
      }
      log.warn?.({ integration: doc._id, driver: doc.driver, code: err.code }, 'Intégration en échec');
      throw err;
    }
  }

  const settled = async (p) => { try { await p; return { ok: true }; } catch (e) { return { ok: false, code: toIntegrationError(e).code }; } };

  /** API `ctx.integrations` : liée à un module (`module` injecté dans les variables des gabarits). */
  function facadeFor(moduleId = null) {
    const send = (instanceId, msg) => settled((async () => { const d = await resolve('notification', instanceId); await run(d, (drv) => drv.send(normalizeMessage({ ...msg, module: moduleId }))); })());
    return {
      list: async ({ category } = {}) => {
        if (category !== undefined && !CATEGORIES.includes(category)) return [];
        return (await repo.list({ category })).filter((d) => d.enabled !== false).map(toOption);
      },
      notify: ({ instanceId, severity, title, message, fields, attachments } = {}) => send(instanceId, { severity, title, message, fields, attachments }),
      email: {
        send: ({ instanceId, to, cc, subject, html, text, attachments, hud } = {}) => settled((async () => {
          const d = await resolve('email', instanceId);
          let body = html;
          if (hud) body = renderHud({ title: hud.title ?? subject, message: hud.message ?? '', bodyHtml: html ?? '', severity: hud.severity, fields: hud.fields ?? [], attachments: attachments ?? [], lang: hud.lang, instanceName: hud.instanceName });
          await run(d, (drv) => drv.send({ to, cc, subject, html: body, text: text ?? hud?.message, attachments }));
        })()),
      },
      storage: {
        upload: async ({ instanceId, path = '', filename, bufferOrStream, contentType, metadata } = {}) => {
          const d = await resolve('storage', instanceId);
          return run(d, (drv) => drv.upload({ path, filename, body: bufferOrStream, contentType, metadata: { ...metadata, module: moduleId } }));
        },
        download: async ({ instanceId, fileIdOrPath } = {}) => {
          const d = await resolve('storage', instanceId);
          const r = await run(d, (drv) => drv.download(String(fileIdOrPath)));
          return { ...r, buffer: () => streamToBuffer(r.stream) };
        },
        list: async ({ instanceId, prefix = '' } = {}) => run(await resolve('storage', instanceId), (drv) => drv.list(String(prefix))),
        delete: async ({ instanceId, fileIdOrPath } = {}) => run(await resolve('storage', instanceId), (drv) => drv.delete(String(fileIdOrPath))),
      },
    };
  }

  /** Test réel d'une instance (même si désactivée). Ne lève jamais : { ok, latencyMs, code? }. */
  async function test(id, { userEmail } = {}) {
    const doc = await getRaw(id);
    const started = Date.now();
    let result;
    try {
      await run(doc, async (drv) => {
        if (doc.category === 'notification') await drv.send(normalizeMessage({ severity: 'info', title: 'OlogicOS — test', message: 'Test de notification / Test notification', module: 'system' }));
        else if (doc.category === 'email') {
          const to = doc.config.defaultRecipients || userEmail;
          await drv.send({ to, subject: 'OlogicOS — test', html: renderHud({ title: 'OlogicOS — test', message: 'Test d\'envoi / Delivery test', severity: 'info' }), text: 'OlogicOS — test' });
        } else {
          const payload = Buffer.from(`ologicos-probe-${Date.now()}`);
          const up = await drv.upload({ path: '', filename: '.ologicos-probe.txt', body: payload, contentType: 'text/plain', metadata: { probe: true } });
          try {
            const back = await streamToBuffer((await drv.download(up.id)).stream);
            if (!back.equals(payload)) throw new IntegrationError('FAILED');
          } finally { await drv.delete(up.id); }
        }
      });
      result = { ok: true, latencyMs: Date.now() - started };
    } catch (e) { result = { ok: false, latencyMs: Date.now() - started, code: toIntegrationError(e).code }; }
    await repo.update(doc._id, { set: { lastTest: { at: now(), ...result } } });
    return result;
  }

  return {
    list: async ({ category } = {}) => (await repo.list({ category })).map(toPublic),
    options: async ({ category } = {}) => (await repo.list({ category })).map(toOption),
    get: async (id) => toPublic(await getRaw(id)),
    create, update, remove, duplicate, setDefault, test, resolve, facadeFor, getDecrypted: async (id) => { const d = await getRaw(id); return { ...toPublic(d), config: decryptAll(d) }; },
    closeAll: () => pool.closeAll(),
    count: async () => (await repo.list()).length,
  };
}

export { secretKeys };
