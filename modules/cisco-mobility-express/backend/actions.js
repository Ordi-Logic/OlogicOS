// Actions sur le contrôleur. Aucune commande libre : templates fixes, valeurs variables validées (validate.js)
// et, pour les cibles (AP, WLAN, client), présentes dans le dernier snapshot.
import { withSession } from './session.js';
import * as P from './parsers.js';
import { CmeError, normConfig, redactConfig, checkApName, checkWlanId, checkMac, checkSlot, checkTxLevel, checkChannel, checkSeconds } from './validate.js';
import { collect } from './collect.js';
import { stateOf, loadLatest } from './state.js';

const EV = 'cisco-mobility-express';

/** Snapshot courant ; collecte à la demande s'il n'en existe pas (ou s'il est périmé de plus de `maxAgeMs`). */
export async function fresh(instance, ctx, { signal, maxAgeMs = 60_000 } = {}) {
  const st = stateOf(instance.id);
  if (!st.snapshot?.controller || Date.now() - st.lastAt > maxAgeMs) await collect(instance, ctx, { signal, force: true });
  const s = await loadLatest(ctx, instance.id);
  if (!s?.controller) throw new CmeError(s?.error ?? 'NOT_READY');
  return s;
}
const afterChange = (instance) => { const st = stateOf(instance.id); st.dirty = true; st.lastAt = 0; st.slowAt = 0; };
const cfgOf = (instance) => normConfig(instance.config);

export async function setWlan(instance, ctx, { wlanId, enabled }, { signal } = {}) {
  const id = checkWlanId(wlanId);
  if (typeof enabled !== 'boolean') throw new CmeError('invalid_input');
  const snap = await fresh(instance, ctx, { signal });
  if (!snap.wlans.some((w) => w.id === id)) throw new CmeError('NOT_FOUND');
  await withSession(cfgOf(instance), ctx, signal, (s) => s.run(`config wlan ${enabled ? 'enable' : 'disable'} ${id}`));
  afterChange(instance);
  return { ok: true, wlanId: id, enabled };
}

export async function flashLed(instance, ctx, { name, seconds = 60 }, { signal } = {}) {
  const ap = checkApName(name); const secs = checkSeconds(seconds, 1, 300);
  const snap = await fresh(instance, ctx, { signal });
  const target = snap.aps.find((a) => a.name === ap);
  if (!target) throw new CmeError('NOT_FOUND');
  if (target.status === 'Disjoined') throw new CmeError('AP_UNAVAILABLE');
  await withSession(cfgOf(instance), ctx, signal, (s) => s.run(`config ap led-state flash ${secs} ${ap}`));
  return { ok: true, ap, seconds: secs };
}

export async function rebootAp(instance, ctx, { name, confirmMaster = false }, { signal } = {}) {
  const ap = checkApName(name);
  const snap = await fresh(instance, ctx, { signal });
  const target = snap.aps.find((a) => a.name === ap);
  if (!target) throw new CmeError('NOT_FOUND');
  if (target.status === 'Disjoined') throw new CmeError('AP_UNAVAILABLE');
  // Redémarrer l'AP maître coupe le contrôleur lui-même : confirmation explicite exigée.
  if (target.role === 'Master' && confirmMaster !== true) throw new CmeError('MASTER_CONFIRM');
  await withSession(cfgOf(instance), ctx, signal, (s) => s.run(`config ap reset ${ap}`, { confirm: true }));
  stateOf(instance.id).lastAt = 0;
  return { ok: true, ap, master: target.role === 'Master' };
}

/** Canal et/ou puissance Tx d'une radio (slot 0 = 2,4 GHz, slot 1 = 5 GHz ; bande lue dans le snapshot si connue). */
export async function setRadio(instance, ctx, { name, slot, txPowerLevel, channel }, { signal } = {}) {
  const ap = checkApName(name); const sl = checkSlot(slot);
  if (txPowerLevel === undefined && channel === undefined) throw new CmeError('invalid_input');
  const snap = await fresh(instance, ctx, { signal });
  const target = snap.aps.find((a) => a.name === ap);
  if (!target) throw new CmeError('NOT_FOUND');
  if (target.status === 'Disjoined') throw new CmeError('AP_UNAVAILABLE');
  const radio = target.radios.find((r) => r.slot === sl);
  const band = (radio?.band ?? (sl === 0 ? '2.4' : '5')) === '2.4' ? 'b' : 'a';
  const lines = [];
  if (txPowerLevel !== undefined) { const l = checkTxLevel(txPowerLevel); lines.push(`config 802.11${band} txPower ap ${l === 'auto' ? 'global' : l} ${ap}`); }
  if (channel !== undefined) { const c = checkChannel(channel, band); lines.push(`config 802.11${band} channel ap ${ap} ${c === 'auto' ? 'global' : c}`); }
  await withSession(cfgOf(instance), ctx, signal, async (s) => {
    for (const l of lines) {
      try { await s.run(l); } catch (e) {
        if (e.code !== 'CLI_ERROR') throw e;
        // Certaines versions exigent la radio désactivée : on la coupe le temps du changement, puis on la rétablit toujours.
        await s.run(`config 802.11${band} disable ${ap}`);
        try { await s.run(l); } finally { await s.run(`config 802.11${band} enable ${ap}`, { allowError: true }).catch(() => {}); }
      }
    }
  });
  afterChange(instance);
  return { ok: true, ap, slot: sl, band: band === 'b' ? '2.4' : '5', txPowerLevel, channel };
}

export async function deauthClient(instance, ctx, { mac }, { signal } = {}) {
  const m = checkMac(mac);
  const snap = await fresh(instance, ctx, { signal });
  if (!snap.clients.some((c) => c.mac === m)) throw new CmeError('NOT_FOUND');
  await withSession(cfgOf(instance), ctx, signal, (s) => s.run(`config client deauthenticate ${m}`));
  stateOf(instance.id).lastAt = 0;
  return { ok: true, mac: m };
}

export async function saveConfig(instance, ctx, { signal } = {}) {
  const out = await withSession(cfgOf(instance), ctx, signal, (s) => s.run('save config', { confirm: true }));
  if (!/saved|saving/i.test(out)) throw new CmeError('SAVE_FAILED');
  stateOf(instance.id).dirty = false;
  const snap = stateOf(instance.id).snapshot;
  if (snap) snap.configDirty = false;
  ctx.events.emit(`${EV}.config-saved`, {}, { instanceId: instance.id, severity: 'info', persist: true });
  return { ok: true, saved: true };
}

/** Informations système + aperçu de la configuration (secrets masqués côté serveur). */
export async function consoleInfo(instance, ctx, { signal } = {}) {
  return withSession(cfgOf(instance), ctx, signal, async (s) => {
    const sysinfo = await s.run('show sysinfo');
    let runConfig = null; let runConfigError = null;
    for (const cmd of ['show run-config summary', 'show run-config commands']) {
      try { runConfig = await s.run(cmd); break; } catch (e) { runConfigError = e.code ?? 'error'; }
    }
    return { sysinfo: redactConfig(sysinfo), runConfig: runConfig === null ? null : redactConfig(runConfig).slice(0, 60_000), runConfigError: runConfig === null ? runConfigError : null };
  });
}

/** Test de connexion (formulaire non enregistré) : login, pagination off, `show sysinfo` (+ résumé des APs). Codes d'erreur uniquement. */
export async function probe(rawCfg, ctx, { signal } = {}) {
  const cfg = normConfig(rawCfg);
  return withSession(cfg, ctx, signal, async (s) => {
    const sys = P.parseSysinfo(await s.run('show sysinfo'));
    let apCount = null; let masterAp = sys.masterAp;
    try {
      const sum = P.parseApSummary(await s.run('show ap summary'));
      apCount = sum.count ?? sum.aps.length;
      if (!masterAp && sum.aps.length) {
        for (const a of sum.aps.slice(0, 16)) {
          const g = P.parseApConfigGeneral(await s.run(`show ap config general ${a.name}`).catch(() => ''));
          if (g.masterHint === true) { masterAp = a.name; break; }
        }
      }
    } catch { /* résumé indisponible : le login a réussi */ }
    return { ok: true, aireosVersion: sys.aireosVersion, masterAp, apCount, name: sys.name };
  });
}
