import { driverFor, actionLines, saveCommand, runningConfigCommand, candidateFeatures } from './drivers/index.js';
import { cliUsable, withCli, slowData } from './cli.js';
import { getModel } from './models.js';
import { normConfig, expandLayout, shortName, checkIface, checkVlan, checkSeconds, checkIp, checkMac, checkHostname, render, ifnumOf, NetError } from './validate.js';
import { probeSnmp } from './snmp.js';
import { stateOf } from './state.js';

const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener?.('abort', () => { clearTimeout(t); rej(new NetError('TIMEOUT')); }, { once: true });
});

/** Résout (config, modèle, driver) d'une instance et vérifie que le CLI est exploitable. */
export async function context(instance, ctx, { needCli = true } = {}) {
  const cfg = normConfig(instance.config);
  const model = await getModel(ctx, cfg.modelId);
  if (!model) throw new NetError('MODEL_NOT_FOUND');
  const driver = driverFor(model.osFamily);
  if (needCli && !cliUsable(cfg, model, driver)) throw new NetError('CLI_UNAVAILABLE');
  return { cfg, model, driver };
}

/** Port du layout par nom (insensible à la casse / forme longue) : retourne le nom canonique du profil. */
export function findPort(model, iface) {
  if (typeof iface !== 'string' || !/^[A-Za-z]{2,24}[0-9]+(\/[0-9]+){0,3}$/.test(iface)) throw new NetError('invalid_input'); // forme longue tolérée, rien d'autre
  checkIface(shortName(iface));
  const p = expandLayout(model.layout).find((x) => shortName(x.name) === shortName(iface));
  if (!p) throw new NetError('UNKNOWN_INTERFACE');
  return p;
}

const refreshSoon = (instance) => { const s = stateOf(instance.id); s.lastAt = 0; s.slowAt = 0; };
const ifaceLine = (driver, port) => render(driver.config.iface, { iface: port.name, ifnum: ifnumOf(port.name) });
const renderAll = (lines, port, extra = {}) => lines.map((l) => render(l, { iface: port.name, ifnum: ifnumOf(port.name), ...extra }));

/** enable | disable | vlan | poe-cycle sur un port. Les capacités du modèle ET du port sont vérifiées d'abord. */
export async function interfaceAction(instance, ctx, { iface, action, vlan, seconds }, { signal } = {}) {
  const { cfg, model, driver } = await context(instance, ctx);
  const port = findPort(model, iface);
  const cap = model.capabilities;
  const run = (fn) => withCli(cfg, driver, ctx, signal, fn);
  let result;
  if (action === 'enable' || action === 'disable') {
    const lines = renderAll(actionLines(driver, model, action === 'enable' ? 'noShutdown' : 'shutdown'), port);
    await run((cli) => cli.config(ifaceLine(driver, port), lines));
    result = { ok: true, action, interface: port.name };
  } else if (action === 'vlan') {
    if (!cap.supportsVlanConfig || !port.l2) throw new NetError('UNSUPPORTED');
    const v = checkVlan(vlan);
    const lines = renderAll(actionLines(driver, model, 'setVlan'), port, { vlan: v });
    await run((cli) => cli.config(ifaceLine(driver, port), lines));
    result = { ok: true, action, interface: port.name, vlan: v };
  } else if (action === 'poe-cycle') {
    if (!cap.supportsPoe || !port.poe) throw new NetError('UNSUPPORTED');
    const secs = checkSeconds(seconds ?? 5, 1, 30);
    const off = renderAll(actionLines(driver, model, 'poeOff'), port); const on = renderAll(actionLines(driver, model, 'poeAuto'), port);
    if (!off.length || !on.length) throw new NetError('UNSUPPORTED');
    await run(async (cli) => {
      await cli.config(ifaceLine(driver, port), off);
      try { await sleep(secs * 1000, signal); } finally { await cli.config(ifaceLine(driver, port), on); } // on rétablit toujours le PoE
    });
    result = { ok: true, action, interface: port.name, seconds: secs };
  } else throw new NetError('invalid_input');
  refreshSoon(instance);
  return result;
}

export async function saveConfig(instance, ctx, { signal } = {}) {
  const { cfg, model, driver } = await context(instance, ctx);
  if (!model.capabilities.supportsSaveConfig) throw new NetError('UNSUPPORTED');
  const sv = saveCommand(driver, model);
  await withCli(cfg, driver, ctx, signal, (cli) => cli.run(sv.command, { confirm: sv.confirm ?? undefined }));
  ctx.events.emit('network-devices.config-saved', {}, { instanceId: instance.id, severity: 'info', persist: true });
  return { ok: true };
}

// ── DHCP (écriture) ────────────────────────────────────────────────────────────────────────────
const dhcpGuard = async (instance, ctx, { signal, needWrite = true } = {}) => {
  const { cfg, model, driver } = await context(instance, ctx);
  const feat = candidateFeatures(model, driver);
  if (!feat.dhcpServer || (needWrite && !driver.dhcpActions)) throw new NetError('UNSUPPORTED');
  const slow = await slowData(instance, cfg, model, driver, ctx, { signal, maxAge: 30_000 }); // détecte aussi le serveur (config)
  const dhcp = slow.dhcp?.ok ? slow.dhcp.v : null;
  if (!dhcp) throw new NetError('UNSUPPORTED'); // aucun pool configuré : pas de serveur DHCP sur cet équipement
  return { cfg, model, driver, dhcp };
};
const afterDhcp = (instance) => { const s = stateOf(instance.id); s.cap = null; refreshSoon(instance); }; // la config DHCP est relue au prochain cycle

const ipNum = (ip) => ip.split('.').reduce((a, o) => (a * 256) + Number(o), 0);
const inPool = (p, ip) => !!p.network && !!p.mask && ((ipNum(ip) & ipNum(p.mask)) >>> 0) === ((ipNum(p.network) & ipNum(p.mask)) >>> 0);

/** Libère un bail dynamique (`clear ip dhcp binding <ip>`). Les réservations statiques ne se libèrent pas. */
export async function dhcpClearBinding(instance, ctx, { ip }, { signal } = {}) {
  checkIp(ip);
  const { cfg, driver, dhcp } = await dhcpGuard(instance, ctx, { signal });
  const b = dhcp.bindings.find((x) => x.ip === ip);
  if (!b) throw new NetError('NOT_FOUND');
  if (b.type === 'manual') throw new NetError('invalid_input');
  const lines = driver.dhcpActions.clearBinding.lines.map((l) => render(l, { ip }));
  await withCli(cfg, driver, ctx, signal, async (cli) => { for (const l of lines) await cli.run(l); });
  afterDhcp(instance);
  return { ok: true, ip };
}

/** Purge les conflits DHCP détectés. */
export async function dhcpClearConflicts(instance, ctx, { signal } = {}) {
  const { cfg, driver } = await dhcpGuard(instance, ctx, { signal });
  const lines = driver.dhcpActions.clearConflicts.lines.map((l) => render(l, {}));
  await withCli(cfg, driver, ctx, signal, async (cli) => { for (const l of lines) await cli.run(l); });
  afterDhcp(instance);
  return { ok: true };
}

/**
 * Réservation statique : fige `ip` pour `mac` dans la configuration DHCP. Si un bail dynamique existe pour cette IP, il est libéré
 * ensuite (le client reprendra la réservation). `save` : enregistre la configuration persistante dans la même session.
 */
export async function dhcpReserve(instance, ctx, { ip, mac, hostname, save = false }, { signal } = {}) {
  checkIp(ip); const m = checkMac(mac);
  const name = hostname ? checkHostname(hostname) : `ip-${ip.replaceAll('.', '-')}`;
  const { cfg, model, driver, dhcp } = await dhcpGuard(instance, ctx, { signal });
  if (!candidateFeatures(model, driver).dhcpReservations) throw new NetError('UNSUPPORTED');
  const pool = dhcp.pools.find((p) => inPool(p, ip));
  if (!pool?.mask) throw new NetError('UNKNOWN_POOL');
  if (dhcp.bindings.some((b) => b.type === 'manual' && (b.ip === ip || b.mac === m))) throw new NetError('CONFLICT');
  const vars = { ip, mask: pool.mask, mac: m, maccisco: m, pool: name };
  const poolLine = render(driver.dhcpActions.reserve.pool, vars);
  const lines = driver.dhcpActions.reserve.lines.map((l) => render(l, vars));
  const lease = dhcp.bindings.find((b) => b.ip === ip && b.type === 'automatic');
  const sv = save && model.capabilities.supportsSaveConfig ? saveCommand(driver, model) : null;
  await withCli(cfg, driver, ctx, signal, async (cli) => {
    try { await cli.config(poolLine, lines); } catch (e) { await cli.config(null, [`no ${poolLine}`]).catch(() => {}); throw e; } // annule une réservation à moitié écrite
    if (lease) { for (const l of driver.dhcpActions.clearBinding.lines) await cli.run(render(l, { ip }), { allowError: true }); }
    if (sv) await cli.run(sv.command, { confirm: sv.confirm ?? undefined });
  });
  afterDhcp(instance);
  return { ok: true, ip, mac: m, hostname: name, pool: pool.name, saved: !!sv };
}

const SECRET_RE = /\b(secret|password|key-string|key|community|encrypted-password|pre-shared-key|authentication-key)(\s+(?:\d\s+)?)\S+/gi;
/** Masque les secrets d'une running-config (mots de passe, hash, communautés SNMP, clés) avant tout envoi au client. */
export function redactConfig(text) {
  return String(text).replace(SECRET_RE, '$1$2********');
}

export async function runningConfig(instance, ctx, { signal } = {}) {
  const { cfg, model, driver } = await context(instance, ctx);
  const text = await withCli(cfg, driver, ctx, signal, (cli) => cli.run(runningConfigCommand(driver, model)));
  return { text: redactConfig(text).slice(0, 400_000), truncated: text.length > 400_000 };
}

/** Test de connexion (formulaire non enregistré) : SNMP sysDescr + session CLI / enable selon les capacités. */
export async function probe(rawCfg, ctx, { signal } = {}) {
  const cfg = normConfig(rawCfg);
  const model = await getModel(ctx, cfg.modelId);
  if (!model) return { ok: false, error: 'MODEL_NOT_FOUND' };
  const driver = driverFor(model.osFamily);
  const res = { ok: true, model: { modelId: model.modelId, modelName: model.modelName, deviceType: model.deviceType }, snmp: null, cli: null };
  if (model.capabilities.supportsSnmp) {
    try { res.snmp = { ok: true, sysDescr: await probeSnmp(cfg, ctx) }; } catch (e) { res.snmp = { ok: false, error: e.code ?? 'error' }; }
  }
  if (cliUsable(cfg, model, driver)) {
    try { res.cli = await withCli(cfg, driver, ctx, signal, async (cli) => ({ ok: true, privileged: cli.privileged })); } catch (e) { res.cli = { ok: false, error: e.code ?? 'error', ...(e.details?.stage ? { stage: e.details.stage } : {}) }; }
  } else if (cfg.useCliSsh || cfg.useCliTelnet) res.cli = { ok: false, error: 'CLI_UNAVAILABLE' };
  res.ok = [res.snmp, res.cli].filter(Boolean).every((x) => x.ok) && !!(res.snmp || res.cli);
  return res;
}
