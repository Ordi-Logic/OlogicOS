import { principalFor } from '../module-loader/index.js';
import { executionSatellites } from '../cluster/placement.js';
import { createSshFederation } from '../module-loader/ssh-federation.js';
import { createInstancesIndex } from '../module-loader/instances-index.js';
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
export function createServiceGateway({ registry, toolRuntime, listInstances, getInstanceAny = null, hostedModules, owns, getStorage = () => null }) {
  const index = createInstancesIndex({ registry, listInstances, getInstanceAny });
  const federation = createSshFederation({ registry, listInstances, getInstanceAny });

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
      } else if (service === 'storage') {
        // Publication locale au satellite : uniquement les sources de CE satellite marquées « publiables », en lecture seule.
        const st = getStorage();
        if (!perms.includes('storage:access') || !st) throw fail('FORBIDDEN');
        if (op === 'list') value = await st.serveSources(String(satelliteId));
        else if (op === 'listShare') value = await st.shareSources(String(satelliteId));
        else if (op === 'resolveShare') {
          if (typeof args?.ref !== 'string' || args.ref.length > 200) throw fail('BAD_REQUEST');
          value = await st.shareResolve(String(satelliteId), args.ref);
        } else if (op === 'resolve') {
          if (typeof args?.ref !== 'string' || args.ref.length > 200) throw fail('BAD_REQUEST');
          value = await st.serveResolve(String(satelliteId), args.ref);
        } else throw fail('BAD_REQUEST');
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
