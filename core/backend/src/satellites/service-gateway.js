import { principalFor } from '../module-loader/index.js';
import { createDockerFederation } from './docker-federation.js';
import { executionSatellites } from '../cluster/placement.js';
import { createSshFederation } from '../module-loader/ssh-federation.js';
import { createInstancesIndex } from '../module-loader/instances-index.js';
import { createDbFederation } from '../module-loader/db-federation.js';
import { dec, enc } from './wire.js';

const MODULE = /^[a-z][a-z0-9-]{0,60}$/;
const TOOL = /^[a-z][a-z0-9_]{0,120}$/;
const fail = (code) => Object.assign(new Error(code), { code });
/** Jamais admin pour le compte d'un satellite : un satellite compromis ne doit pas ouvrir les outils cœur d'administration. */
const cappedRole = (r) => (r === 'viewer' ? 'viewer' : 'operator');

/**
 * Passerelle de services du maître pour les satellites (canal `svc`) : `ctx.instancesIndex` et `ctx.mcp` des modules qui s'y exécutent.
 * Bornes : le satellite doit héberger le module appelant, ce module doit déclarer la permission correspondante, le rôle est plafonné
 * à `operator`, `internal` n'est jamais accordé, les erreurs sont génériques. La politique effective (droits, validation, approbation,
 * audit, masquage des secrets) reste celle de `toolRuntime`, côté maître.
 */
export function createServiceGateway({ registry, toolRuntime, listInstances, getInstanceAny = null, hostedModules, owns, getStorage = () => null, usersFacade = null, instancesService = null, exposure = null, now = Date.now }) {
  const dockerFederation = createDockerFederation({ registry, listInstances, getInstanceAny });
  /** Ids des instances exécutées par ce satellite. */
  const mineOf = async (satelliteId) => new Set((await listInstances({})).filter((i) => executionSatellites(i).includes(String(satelliteId))).map((i) => String(i.id)));
  const index = createInstancesIndex({ registry, listInstances, getInstanceAny });
  const federation = createSshFederation({ registry, listInstances, getInstanceAny });
  const dbFederation = createDbFederation({ registry, listInstances, getInstanceAny });

  // Bases qu'un satellite peut résoudre : celles référencées (clés `satellite.databaseRefs` du manifeste, valeur JSON portant `dbInstanceId`)
  // par une instance du module appelant exécutée SUR CE SATELLITE. Instantané court : une référence retirée cesse d'être servie en quelques secondes.
  const dbRefCache = new Map();
  async function referencedDbs(satelliteId, moduleId) {
    const key = `${satelliteId}|${moduleId}`;
    const hit = dbRefCache.get(key);
    if (hit && now() - hit.at < 5_000) return hit.ids;
    const ids = new Set();
    const keys = registry.get(moduleId)?.manifest?.satellite?.databaseRefs ?? [];
    if (getInstanceAny && keys.length) {
      for (const i of await listInstances({ moduleId })) {
        if (i.enabled === false || !executionSatellites(i).includes(String(satelliteId))) continue;
        const cfg = (await getInstanceAny(String(i.id)).catch(() => null))?.config ?? {};
        for (const k of keys) {
          let v = cfg[k];
          if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } }
          for (const d of Array.isArray(v) ? v : [v]) if (d && typeof d === 'object' && typeof d.dbInstanceId === 'string' && d.dbInstanceId) ids.add(d.dbInstanceId);
        }
      }
    }
    if (dbRefCache.size > 500) dbRefCache.clear();
    dbRefCache.set(key, { at: now(), ids });
    return ids;
  }

  // Comptes OlogicOS qu'un satellite peut résoudre/vérifier : ceux listés (`ologicosUsers`) dans la configuration d'une instance du module
  // appelant qui s'exécute SUR CE SATELLITE. Instantané court : un compte retiré d'une instance cesse d'être servi en quelques secondes.
  const allowedCache = new Map();
  const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
  async function allowedUsers(satelliteId, moduleId) {
    const key = `${satelliteId}|${moduleId}`;
    const hit = allowedCache.get(key);
    if (hit && now() - hit.at < 5_000) return hit;
    const ids = new Set(); const groupIds = new Set(); let twoFactor = false;
    if (getInstanceAny) {
      for (const i of await listInstances({ moduleId })) {
        if (!executionSatellites(i).includes(String(satelliteId))) continue;
        const full = await getInstanceAny(String(i.id)).catch(() => null);
        if (full?.config?.allowTwoFactor === true || full?.config?.allowTwoFactor === 'true') twoFactor = true;
        for (const u of String(full?.config?.ologicosUsers ?? '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean)) ids.add(u);
        for (const g of String(full?.config?.ologicosGroups ?? '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean)) groupIds.add(g);
      }
    }
    // Membres des groupes sélectionnés : autorisés au même titre que les comptes listés.
    for (const g of groupIds) { const r = usersFacade?.resolveGroup ? await usersFacade.resolveGroup(g).catch(() => null) : null; for (const m of r?.memberIds ?? []) ids.add(m); }
    allowedCache.set(key, { at: now(), ids, groupIds, twoFactor });
    return { ids, groupIds, twoFactor };
  }
  // Un satellite compromis ne doit pas pouvoir deviner des mots de passe du portail à travers le maître : 10 échecs / minute / (satellite, compte).
  const failures = new Map();
  const throttled = (k) => { const e = failures.get(k); return Boolean(e && now() - e.t < 60_000 && e.n >= 10); };
  const noteFailure = (k) => { const e = failures.get(k); if (!e || now() - e.t >= 60_000) { if (failures.size > 5000) failures.clear(); failures.set(k, { n: 1, t: now() }); } else e.n += 1; };

  async function handle(satelliteId, msg) {
    try {
      const { service, op, moduleId } = msg ?? {};
      if (typeof moduleId !== 'string' || !MODULE.test(moduleId) || typeof service !== 'string' || typeof op !== 'string') throw fail('BAD_REQUEST');
      if (!(await hostedModules(satelliteId)).has(moduleId)) throw fail('FORBIDDEN');
      const perms = registry.get(moduleId)?.manifest?.permissions ?? [];
      const args = msg.args === undefined ? {} : dec(msg.args);
      let value;
      if (service === 'instancesIndex') {
        if (!perms.includes('instances:read')) throw fail('FORBIDDEN');
        if (op === 'installedModules') value = index.installedModules();
        else if (op === 'list') value = await index.list({ moduleId: typeof args?.moduleId === 'string' && MODULE.test(args.moduleId) ? args.moduleId : undefined });
        else throw fail('BAD_REQUEST');
      } else if (service === 'federation') {
        // Cibles SSH : uniquement les instances assignées à CE satellite (leurs secrets ne vont jamais à un autre site).
        if (!perms.includes('ssh:federate')) throw fail('FORBIDDEN');
        if (op === 'list') {
          const mine = new Set((await listInstances({})).filter((i) => executionSatellites(i).includes(String(satelliteId))).map((i) => String(i.id)));
          value = (await federation.list()).filter((t) => mine.has(String(t.sourceInstanceId)));
        } else if (op === 'resolve') {
          const iid = typeof args?.id === 'string' ? args.id : '';
          if (!iid || !(await owns(satelliteId, iid))) throw fail('FORBIDDEN');
          value = await federation.resolve(iid);
        } else throw fail('BAD_REQUEST');
      } else if (service === 'dockerHosts') {
        // Hôtes Docker (équivalent root) : uniquement les instances assignées à CE satellite, comme les cibles SSH.
        if (!perms.includes('docker:federate')) throw fail('FORBIDDEN');
        if (op === 'list') {
          const mine = await mineOf(satelliteId);
          value = (await dockerFederation.list()).filter((t) => mine.has(String(t.sourceInstanceId)));
        } else if (op === 'resolve') {
          const iid = typeof args?.id === 'string' ? args.id : '';
          if (!iid || !(await owns(satelliteId, iid))) throw fail('FORBIDDEN');
          value = await dockerFederation.resolve(iid);
        } else throw fail('BAD_REQUEST');
      } else if (service === 'exposure') {
        // Expositions du même site seulement : les instances exécutées par ce satellite.
        if (!perms.includes('exposure:read') || !exposure || op !== 'list') throw fail('FORBIDDEN');
        const mine = await mineOf(satelliteId);
        value = (await exposure.list({ moduleId: typeof args?.moduleId === 'string' && MODULE.test(args.moduleId) ? args.moduleId : undefined })).filter((x) => mine.has(x.instanceId));
      } else if (service === 'databases') {
        // Bases attachées : uniquement celles référencées par une instance de CE module sur CE satellite. Les identifiants ne transitent que par le tunnel TLS épinglé.
        if (!perms.includes('databases:resolve')) throw fail('FORBIDDEN');
        const ids = await referencedDbs(satelliteId, moduleId);
        if (op === 'list') value = (await dbFederation.list()).filter((d) => ids.has(String(d.sourceInstanceId)));
        else if (op === 'resolve') {
          const iid = typeof args?.id === 'string' ? args.id : '';
          if (!iid || !ids.has(iid)) throw fail('FORBIDDEN');
          value = await dbFederation.resolve(iid);
        } else throw fail('BAD_REQUEST');
      } else if (service === 'storage') {
        // Publication locale au satellite : uniquement les sources de CE satellite marquées « publiables », en lecture seule.
        const st = getStorage();
        if (!perms.includes('storage:access') || !st) throw fail('FORBIDDEN');
        if (op === 'list') value = await st.serveSources(String(satelliteId));
        else if (op === 'listShare') value = await st.shareSources(String(satelliteId), moduleId);
        else if (op === 'resolveShare') {
          if (typeof args?.ref !== 'string' || args.ref.length > 200) throw fail('BAD_REQUEST');
          value = await st.shareResolve(String(satelliteId), args.ref, moduleId);
        } else if (op === 'resolve') {
          if (typeof args?.ref !== 'string' || args.ref.length > 200) throw fail('BAD_REQUEST');
          value = await st.serveResolve(String(satelliteId), args.ref);
        } else throw fail('BAD_REQUEST');
      } else if (service === 'users') {
        const need = { resolve: 'users:resolve', resolveGroup: 'users:resolve', verifyPassword: 'users:verify', getNtHash: 'users:credential' }[op];
        if (!need || !perms.includes(need) || !usersFacade) throw fail('FORBIDDEN');
        const uid = typeof args?.id === 'string' ? args.id : '';
        if (op === 'resolveGroup') {
          // Seuls les groupes sélectionnés dans une instance de CE module hébergée par CE satellite.
          if (!USER_ID.test(uid) || !(await allowedUsers(satelliteId, moduleId)).groupIds.has(uid)) throw fail('FORBIDDEN');
          value = await usersFacade.resolveGroup(uid);
        } else if (!USER_ID.test(uid) || !(await allowedUsers(satelliteId, moduleId)).ids.has(uid)) throw fail('FORBIDDEN');
        else if (op === 'resolve') value = await usersFacade.resolve(uid);
        else if (op === 'getNtHash') value = await usersFacade.getNtHash(uid);
        else {
          const k = `${satelliteId}|${uid}`;
          if (throttled(k)) throw fail('RATE_LIMITED');
          // Le second facteur n'est ignoré que si une instance de CE module sur CE satellite l'a explicitement autorisé.
          value = await usersFacade.verifyPassword(uid, args.password, { allowTwoFactor: args.allowTwoFactor === true && (await allowedUsers(satelliteId, moduleId)).twoFactor });
          if (!value?.ok) noteFailure(k);
        }
      } else if (service === 'instances') {
        // Mise à jour de configuration d'une instance de CE module hébergée par CE satellite (ex. liste de comptes). Jamais de création ni de suppression.
        if (!perms.includes('instances:manage') || !instancesService || op !== 'update') throw fail('FORBIDDEN');
        const iid = typeof args?.id === 'string' ? args.id : '';
        if (!iid || !(await owns(satelliteId, iid, moduleId))) throw fail('FORBIDDEN');
        const config = args?.config;
        if (!config || typeof config !== 'object' || Array.isArray(config)) throw fail('BAD_REQUEST');
        await instancesService.update(iid, { config }, null);
        value = { ok: true };
      } else if (service === 'mcp') {
        if (!perms.includes('mcp:invoke') || !toolRuntime) throw fail('FORBIDDEN');
        const o = args?.opts && typeof args.opts === 'object' ? args.opts : {};
        const principal = principalFor(moduleId, {
          actor: typeof o.actor === 'string' ? o.actor.slice(0, 60) : undefined, readOnly: o.readOnly === true,
          role: cappedRole(o.role), modules: Array.isArray(o.modules) ? o.modules.filter((m) => typeof m === 'string').slice(0, 200) : undefined,
        });
        if (op === 'listTools') value = toolRuntime.describeTools(principal);
        else if (op === 'callTool' || op === 'precheck') {
          if (typeof args.name !== 'string' || !TOOL.test(args.name) || (args.args != null && typeof args.args !== 'object')) throw fail('BAD_REQUEST');
          value = await toolRuntime[op](principal, args.name, args.args ?? {});
        } else throw fail('BAD_REQUEST');
      } else throw fail('BAD_REQUEST');
      return { ok: true, value: enc(value ?? null) };
    } catch (e) {
      return { ok: false, code: e.code && /^[A-Z_]+$/.test(String(e.code)) ? e.code : 'SVC_ERROR' };
    }
  }
  return { handle };
}
