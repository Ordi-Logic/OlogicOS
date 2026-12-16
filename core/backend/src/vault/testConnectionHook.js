// « Tester la connexion » depuis un formulaire non enregistré dont un bloc vient du coffre : le cœur résout `vaultBindings`
// dans le corps de POST /api/modules/<id>/test-connection, avant la validation du schéma de la route. Admin uniquement, audité.
import { guardPath } from '../auth/route-path.js';
import { auditRow } from './audit.js';

const PATH = /^\/api\/modules\/([a-z][a-z0-9-]*)\/test-connection\/?$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** À appeler AVANT l'enregistrement des routes des modules (un hook Fastify ne vaut que pour les routes ajoutées après lui). */
export function installTestConnectionHook(app, { vault, registry, audit }) {
  app.addHook('preValidation', async (req, reply) => {
    if (req.method !== 'POST' || !isObj(req.body)) return;
    const m = PATH.exec(guardPath(req).split('?')[0]);
    if (!m) return;
    // Certains modules imbriquent la configuration sous `config`.
    const holder = isObj(req.body.config) && req.body.config.vaultBindings !== undefined ? req.body.config : req.body;
    const bindings = holder.vaultBindings;
    if (bindings === undefined) return;
    delete holder.vaultBindings;
    if (req.currentUser?.role !== 'admin') return reply.code(403).send({ error: 'forbidden' });
    if (!isObj(bindings)) return reply.code(400).send({ error: 'VAULT_INVALID' });
    if (!Object.keys(bindings).length) return;
    const manifest = registry.get(m[1])?.manifest;
    if (!manifest) return;
    let resolved;
    try { resolved = await vault.resolveBindings(manifest, bindings, { user: req.currentUser }); } catch (e) {
      if (!e?.vault) throw e;
      return reply.code(e.statusCode).send({ error: e.code, message: e.code, ...e.vault });
    }
    try { for (const credential of resolved.entries) await audit.insert(auditRow(req, 'TEST', { credential })); } catch {
      return reply.code(503).send({ error: 'VAULT_AUDIT_UNAVAILABLE' });
    }
    const target = req.body.config && m[1] && isObj(req.body.config) ? req.body.config : req.body;
    for (const k of resolved.clear) delete target[k];
    Object.assign(target, resolved.values);
  });
}
