// Collecte CLI : états de ports, PoE, puis jeu « lent » (VLAN, MAC, routage, tunnels, NAT, running-config).
import { openCli, withHostLock } from './session.js';
import { runningConfigCommand } from './drivers/index.js';
import { parseRunningInterfaces } from './drivers/common.js';
import { stateOf } from './state.js';
import { render } from './validate.js';

export const SLOW_MS = 60_000;
const wrap = async (fn) => { try { return { ok: true, v: await fn() }; } catch (e) { return { ok: false, code: e.code ?? 'error', ...(e.details?.stage ? { stage: e.details.stage } : {}) }; } };

/** Le CLI est-il utilisable pour (instance, modèle) ? */
export function cliUsable(cfg, model, driver) {
  if (!driver?.prompt) return false;
  if (cfg.useCliSsh) return model.capabilities.supportsSshCli && !!cfg.username && !!cfg.password;
  if (cfg.useCliTelnet) return model.capabilities.supportsTelnet;
  return false;
}

const lockKey = (cfg) => `${cfg.host}`;

/** Exécute `fn(cli)` dans une session CLI sérialisée par hôte. */
export const withCli = (cfg, driver, ctx, signal, fn) => withHostLock(lockKey(cfg), async () => {
  const cli = await openCli(cfg, driver, ctx, { signal });
  try { return await fn(cli); } finally { cli.close(); }
});

// Après un délai dépassé la sortie de la commande peut encore arriver : lue comme réponse de la suivante, elle fausserait tout.
// La session est donc déclarée cassée et les commandes restantes sont ignorées (elle est fermée en fin de cycle).
const guarded = async (cli, fn) => {
  if (cli.broken) return { ok: false, code: 'TIMEOUT', stage: 'command' };
  const r = await wrap(fn);
  if (!r.ok && r.code === 'TIMEOUT') cli.broken = true;
  return r;
};

async function runParsed(cli, driver, key, extra = {}) {
  const tpl = driver.cmd[key];
  if (!tpl || !driver.parse[key]) return { ok: false, code: 'UNSUPPORTED' };
  const cmd = extra.vars ? render(tpl, extra.vars) : tpl;
  return guarded(cli, async () => driver.parse[key](await cli.run(cmd, { allowError: extra.allowError })));
}

/** Commandes à chaque cycle : état des ports (si pas de SNMP) et PoE. */
export function fastCli(cfg, model, driver, ctx, { signal, needStatus }) {
  const cap = model.capabilities;
  if (!needStatus && !cap.supportsPoe) return Promise.resolve(null);
  return withCli(cfg, driver, ctx, signal, async (cli) => {
    const out = {};
    if (needStatus) out.status = await runParsed(cli, driver, 'status');
    if (cap.supportsPoe) out.poe = await runParsed(cli, driver, 'poe');
    return out;
  });
}

/** Jeu lent : mis en cache 60 s dans l'état (utilisé aussi par les routes / MCP). */
export function slowCli(cfg, model, driver, ctx, { signal }) {
  const cap = model.capabilities;
  return withCli(cfg, driver, ctx, signal, async (cli) => {
    const out = { at: Date.now() };
    out.vlans = await runParsed(cli, driver, 'vlans');
    out.mac = await runParsed(cli, driver, 'mac');
    out.lldp = await runParsed(cli, driver, 'lldp', { allowError: true }); // voisins : indisponible ⇒ { ok:false } (jamais bloquant)
    out.cdp = await runParsed(cli, driver, 'cdp', { allowError: true });
    if (driver.needsRunningConfig) {
      out.ifaceCfg = await guarded(cli, async () => parseRunningInterfaces(await cli.run(runningConfigCommand(driver, model), { allowError: true })));
    }
    if (cap.supportsRoutingTable || cap.supportsTunnels) {
      out.ipBrief = await runParsed(cli, driver, 'ipBrief');
      out.ip6Brief = await runParsed(cli, driver, 'ip6Brief');
    }
    if (cap.supportsRoutingTable) {
      out.routes4 = await runParsed(cli, driver, 'routes4');
      out.routes6 = await runParsed(cli, driver, 'routes6');
    }
    if (cap.supportsTunnels && out.ipBrief?.ok) {
      const names = out.ipBrief.v.filter((r) => /^tunnel\d+$/i.test(r.name)).slice(0, 8).map((r) => r.name);
      out.tunnels = [];
      for (const name of names) {
        const r = await guarded(cli, async () => driver.parse.tunnel(await cli.run(driver.cmd.tunnel.replace('{tunnel}', name), { allowError: true })));
        out.tunnels.push({ name, ...(r.ok ? r.v : {}), ok: r.ok });
      }
    }
    if (cap.supportsNat) out.nat = await runParsed(cli, driver, 'nat');
    return out;
  });
}

/** Jeu lent via le cache de l'état. */
export async function slowData(instance, cfg, model, driver, ctx, { signal, maxAge = SLOW_MS, force = false } = {}) {
  const st = stateOf(instance.id);
  if (!force && st.slow && Date.now() - st.slowAt < maxAge) return st.slow;
  if (st.slowRunning) return st.slowRunning;
  st.slowRunning = slowCli(cfg, model, driver, ctx, { signal }).then((v) => { st.slow = v; st.slowAt = Date.now(); return v; }).finally(() => { st.slowRunning = null; });
  return st.slowRunning;
}
