// Collecte CLI : états de ports, PoE, puis jeu « lent » (VLAN, MAC, routage, tunnels, NAT, running-config).
import { openCli, withHostLock } from './session.js';
import { runningConfigCommand, candidateFeatures } from './drivers/index.js';
import { parseRunningInterfaces } from './drivers/common.js';
import { buildDhcpPools, mergeBindings } from './drivers/dhcp.js';
import { stateOf } from './state.js';
import { render } from './validate.js';

export const SLOW_MS = 60_000;
const CAP_MS = 600_000; // re-détection du serveur DHCP (config) : rare, et jamais de commandes DHCP si absent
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
export function slowCli(cfg, model, driver, ctx, { signal, st = null }) {
  const cap = model.capabilities;
  const feat = candidateFeatures(model, driver);
  return withCli(cfg, driver, ctx, signal, async (cli) => {
    const out = { at: Date.now() };
    out.vlans = await runParsed(cli, driver, 'vlans');
    out.mac = await runParsed(cli, driver, 'mac');
    // voisins : indisponible ⇒ { ok:false } (jamais bloquant) ; commande non déclarée par le pilote ⇒ ignorée
    if (driver.cmd.lldp) out.lldp = await runParsed(cli, driver, 'lldp', { allowError: true });
    if (driver.cmd.cdp) out.cdp = await runParsed(cli, driver, 'cdp', { allowError: true });
    // running-config lue une seule fois : interfaces (SBX / Omada) et configuration DHCP (pools, réservations).
    const dhcpFromRc = feat.dhcpServer && driver.cmd.dhcpConfig === driver.cmd.runningConfig;
    let rc = null;
    if (driver.needsRunningConfig || dhcpFromRc) rc = await guarded(cli, () => cli.run(runningConfigCommand(driver, model), { allowError: true }));
    if (driver.needsRunningConfig) out.ifaceCfg = rc.ok ? { ok: true, v: parseRunningInterfaces(rc.v) } : rc;
    if (cap.supportsRoutingTable || cap.supportsTunnels) {
      out.ipBrief = await runParsed(cli, driver, 'ipBrief');
      if (driver.cmd.ip6Brief) out.ip6Brief = await runParsed(cli, driver, 'ip6Brief'); // absent sur SBX (SG300 / SG350X)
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
    if (feat.arpTable && driver.cmd.arp) out.arp = await runParsed(cli, driver, 'arp', { allowError: true });
    if (feat.dhcpServer) out.dhcp = await dhcpData(cli, driver, st, rc, out.ipBrief);
    return out;
  });
}

/**
 * Données DHCP : détection du serveur (config : pools / réservations) mise en cache 10 min ; si absent ⇒ AUCUNE commande DHCP (pas d'erreur CLI).
 * Retourne { ok, v: null } (non détecté) ou { ok, v: { pools, bindings, conflicts, reservations } }.
 */
async function dhcpData(cli, driver, st, rc, ipBrief) {
  const now = Date.now();
  if (!st?.cap || now - st.cap.at > CAP_MS) {
    const prev = st?.cap;
    const cfgRes = rc ? (rc.ok ? { ok: true, v: driver.parse.dhcpConfig(rc.v) } : rc) : await runParsed(cli, driver, 'dhcpConfig', { allowError: true });
    const cap = cfgRes.ok
      ? { at: now, dhcpServer: cfgRes.v.pools.length > 0 || cfgRes.v.reservations.length > 0, config: cfgRes.v }
      : { at: now - CAP_MS + 60_000, dhcpServer: false, config: null, code: cfgRes.code }; // échec de lecture : nouvel essai dans 1 min
    // Un serveur DHCP déjà détecté n'est pas oublié sur une lecture ratée, ni sur une seule lecture vide (sortie tronquée) :
    // on garde sa configuration et on relit dans 1 min.
    const misses = (prev?.misses ?? 0) + (cfgRes.ok ? 1 : 0);
    const keep = prev?.dhcpServer && !cap.dhcpServer && misses < 2;
    if (st) st.cap = keep ? { ...prev, at: now - CAP_MS + 60_000, misses } : cap; else return { ok: true, v: null };
  }
  const cap = st.cap;
  if (!cap.dhcpServer) return cap.code ? { ok: false, code: cap.code } : { ok: true, v: null };
  const bindings = await runParsed(cli, driver, 'dhcpBindings'); // refus de la commande = échec, jamais « aucun bail »
  if (!bindings.ok) return bindings;
  const conflicts = driver.cmd.dhcpConflicts ? await runParsed(cli, driver, 'dhcpConflicts', { allowError: true }) : { ok: true, v: [] };
  const stats = driver.cmd.dhcpPoolStats ? await runParsed(cli, driver, 'dhcpPoolStats', { allowError: true }) : { ok: true, v: [] };
  const pools = buildDhcpPools({ config: cap.config, stats: stats.ok ? stats.v : [], bindings: bindings.v, ipBrief: ipBrief?.ok ? ipBrief.v : [] });
  return { ok: true, v: { pools, bindings: mergeBindings({ bindings: bindings.v, config: cap.config, pools }), conflicts: conflicts.ok ? conflicts.v : [], reservations: cap.config.reservations } };
}

/** Section en échec : la dernière lecture réussie est conservée, marquée `stale` (l'onglet et ses données restent). */
function keepPrevious(prev, next) {
  for (const [k, r] of Object.entries(next)) {
    if (r?.ok === false && prev?.[k]?.ok && prev[k].v != null) next[k] = { ...prev[k], stale: r.code, ...(r.stage ? { stage: r.stage } : {}) };
  }
  return next;
}

/** Jeu lent via le cache de l'état. */
export async function slowData(instance, cfg, model, driver, ctx, { signal, maxAge = SLOW_MS, force = false } = {}) {
  const st = stateOf(instance.id);
  if (!force && st.slow && Date.now() - st.slowAt < maxAge) return st.slow;
  if (st.slowRunning) return st.slowRunning;
  st.slowRunning = slowCli(cfg, model, driver, ctx, { signal, st }).then((v) => { st.slow = keepPrevious(st.slow, v); st.slowAt = Date.now(); return st.slow; }).finally(() => { st.slowRunning = null; });
  return st.slowRunning;
}
