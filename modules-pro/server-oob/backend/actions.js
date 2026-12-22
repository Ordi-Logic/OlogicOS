import { createRedfish, normSystem } from './redfish.js';
import { createIpmi, ipmiPowerArg } from './ipmi.js';
import { normConfig, checkPower, OobError } from './validate.js';
import { stateOf } from './state.js';

/** Redfish d'abord ; en mode hybride, repli IPMI sauf si le BMC a refusé nos identifiants/droits. */
async function viaEither(cfg, rfFn, ipFn) {
  let err;
  if (cfg.useRedfish) {
    try { return await rfFn(); } catch (e) { err = e; if (!cfg.useIpmi || ['AUTH', 'FORBIDDEN'].includes(e.code)) throw e; }
  }
  if (cfg.useIpmi) return ipFn();
  throw err ?? new OobError('UNSUPPORTED');
}

const refreshSoon = (instance) => { stateOf(instance.id).lastAt = 0; stateOf(instance.id).selCache = null; };

export async function power(instance, ctx, action, { signal } = {}) {
  checkPower(action);
  const cfg = normConfig(instance.config);
  await viaEither(cfg, () => createRedfish(cfg, ctx, { signal }).reset(action), () => createIpmi(cfg, ctx, { signal }).power(ipmiPowerArg(action)));
  refreshSoon(instance);
  return { ok: true, action };
}

export async function setLed(instance, ctx, on, { signal } = {}) {
  const cfg = normConfig(instance.config);
  await viaEither(cfg, () => createRedfish(cfg, ctx, { signal }).setLed(on), () => createIpmi(cfg, ctx, { signal }).identify(on));
  refreshSoon(instance);
  return { ok: true, on };
}

export async function clearSel(instance, ctx, { signal } = {}) {
  const cfg = normConfig(instance.config);
  await viaEither(cfg, () => createRedfish(cfg, ctx, { signal }).clearSel(), () => createIpmi(cfg, ctx, { signal }).clearSel());
  const st = stateOf(instance.id);
  if (st.snapshot) st.snapshot.sel = [];
  if (st.slow) st.slow.at = 0; // SEL relu au prochain tick
  refreshSoon(instance);
  return { ok: true };
}

/** Identité d'un BMC (test de connexion) ; `cfg` brut, non enregistré. */
export async function probe(rawCfg, ctx, { timeoutMs = 10_000 } = {}) {
  const cfg = normConfig(rawCfg);
  let rfErr;
  if (cfg.useRedfish) {
    try {
      const rf = createRedfish(cfg, ctx, { timeoutMs });
      const [sys, mgr] = await Promise.all([rf.system(), rf.manager().catch(() => null)]);
      return { ...normSystem(sys, mgr), engine: 'redfish' };
    } catch (e) { rfErr = e; if (!cfg.useIpmi || ['AUTH', 'FORBIDDEN'].includes(e.code)) throw e; }
  }
  const ip = createIpmi(cfg, ctx, { timeoutMs });
  const [id, powerState] = await Promise.all([ip.identity(), ip.powerStatus()]);
  if (!id.model && !id.bmcFirmware && rfErr) throw rfErr;
  return { ...id, biosVersion: null, powerState, health: null, ledOn: null, engine: 'ipmi' };
}
