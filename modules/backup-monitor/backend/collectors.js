// Normalisation multi-sources → modèle unique (asset / job / datastore). Fonctions pures, testées sur fixtures.
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const iso = (sec) => (num(sec) !== null ? new Date(num(sec) * 1000).toISOString() : null);
const isoMs = (ms) => (num(ms) !== null ? new Date(num(ms)).toISOString() : null);
const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const round1 = (n) => Math.round(n * 10) / 10;
const arr = (v) => (Array.isArray(v) ? v : []);
const maxIso = (a, b) => (!a ? b : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b);

/** Date de départ d'une tâche à partir de son UPID (6e champ, hexadécimal, en secondes). */
export function upidStart(upid) {
  const p = String(upid).split(':');
  const n = Number.parseInt(p[5] ?? '', 16);
  return Number.isFinite(n) ? n : null;
}

// ── PBS ──────────────────────────────────────────────────────────────────────────────────────────
export function normDatastoreUsage(list) {
  return arr(list).filter((d) => d && typeof d.store === 'string').map((d) => {
    const total = num(d.total); const used = num(d.used); const avail = num(d.avail);
    return { store: d.store, totalB: total, usedB: used, availB: avail ?? (total !== null && used !== null ? total - used : null), usedPct: total ? round1(((used ?? 0) / total) * 100) : null, estimatedFull: iso(d['estimated-full-date']) };
  });
}

/** Facteur de déduplication = données indexées / octets réellement stockés (gc-status). null si GC jamais exécuté. */
export function normGcStatus(status) {
  const gc = status?.['gc-status'];
  if (!gc) return { dedupFactor: null, gcUpid: null, pendingB: null };
  const disk = num(gc['disk-bytes']); const idx = num(gc['index-data-bytes']);
  return { dedupFactor: disk && idx !== null ? round1(idx / disk) : null, gcUpid: typeof gc.upid === 'string' ? gc.upid : null, pendingB: num(gc['pending-bytes']) };
}

const KIND = { backup: 'backup', verify: 'verify', verificationjob: 'verify', verify_group: 'verify', verify_snapshot: 'verify', verify_all: 'verify', prune: 'prune', prunejob: 'prune', garbage_collection: 'gc' };

/** Tâches PBS → jobs. `status` PBS : « OK », « WARNINGS: n », ou message d'erreur ; absent tant que la tâche tourne. */
export function normPbsTasks(tasks) {
  const out = [];
  for (const t of arr(tasks)) {
    const kind = KIND[t?.worker_type]; const upid = t?.upid;
    if (!kind || typeof upid !== 'string') continue;
    const started = num(t.starttime) ?? upidStart(upid); const ended = num(t.endtime);
    const raw = str(t.status, 500);
    const running = ended === null && !raw;
    const status = running ? 'running' : raw === 'OK' ? 'ok' : raw.startsWith('WARNINGS') ? 'warning' : 'failed';
    const wid = str(t.worker_id, 200);
    const m = /(?:^|:)(vm|ct|host)\/([A-Za-z0-9_.-]+)$/.exec(wid);
    out.push({
      jobId: upid, kind, status, source: 'pbs', store: wid.split(':')[0] || null, assetId: m ? `${m[1]}/${m[2]}` : null,
      startedAt: iso(started), endedAt: iso(ended), durationSec: started !== null && ended !== null ? Math.max(0, ended - started) : null,
      error: status === 'failed' ? raw : status === 'warning' ? raw : null,
    });
  }
  return out;
}

/**
 * Groupes + snapshots d'un datastore → assets. Un snapshot listé est une sauvegarde complète (les incomplètes n'ont pas de manifeste).
 * `tasks` (déjà normalisées) fournit le dernier run par actif pour détecter un échec postérieur au dernier snapshot.
 */
export function normPbsAssets(store, groups, snapshots, tasks = []) {
  const byKey = new Map();
  const ensure = (type, id) => {
    const key = `${type}/${id}`;
    if (!byKey.has(key)) byKey.set(key, { assetId: key, assetType: type, name: key, source: 'pbs', store, restorePoints: 0, sizeBytes: null, lastSuccessAt: null, lastRunAt: null, lastRunStatus: null, verifyState: 'none', lastVerifyAt: null, _newest: -1 });
    return byKey.get(key);
  };
  for (const g of arr(groups)) if (g?.['backup-type'] && g?.['backup-id']) { const a = ensure(g['backup-type'], g['backup-id']); a.restorePoints = num(g['backup-count']) ?? a.restorePoints; a.lastSuccessAt = maxIso(a.lastSuccessAt, iso(g['last-backup'])); if (g.comment) a.name = `${a.assetId} — ${str(g.comment, 80)}`; }
  for (const s of arr(snapshots)) {
    if (!s?.['backup-type'] || !s?.['backup-id']) continue;
    const a = ensure(s['backup-type'], s['backup-id']); const t = num(s['backup-time']);
    if (t === null) continue;
    const vs = s.verification?.state;
    if (vs !== 'failed') a.lastSuccessAt = maxIso(a.lastSuccessAt, iso(t)); // un snapshot dont la vérification a échoué n'est pas « sain »
    if (t > a._newest) { // l'état de vérification est celui du snapshot le plus récent
      a._newest = t; a.sizeBytes = num(s.size); a.verifyState = vs === 'ok' ? 'ok' : vs === 'failed' ? 'failed' : 'none';
      a.lastVerifyAt = typeof s.verification?.upid === 'string' ? iso(upidStart(s.verification.upid)) : null;
    }
  }
  const latest = new Map();
  for (const j of tasks) if (j.kind === 'backup' && j.assetId && j.store === store && j.status !== 'running' && j.startedAt) { const p = latest.get(j.assetId); if (!p || Date.parse(j.startedAt) > Date.parse(p.startedAt)) latest.set(j.assetId, j); }
  for (const a of byKey.values()) {
    const j = latest.get(a.assetId);
    a.lastRunAt = j?.startedAt ?? a.lastSuccessAt; a.lastRunStatus = j ? (j.status === 'ok' ? 'ok' : j.status) : (a.lastSuccessAt ? 'ok' : null);
    delete a._newest;
  }
  return [...byKey.values()];
}

// ── PVE ──────────────────────────────────────────────────────────────────────────────────────────
export function normPveBackupJobs(list) {
  return arr(list).filter((j) => j && typeof j.id === 'string').map((j) => ({
    id: j.id, enabled: j.enabled === undefined ? true : !!Number(j.enabled), schedule: str(j.schedule ?? j['repeat-missed'], 80), storage: str(j.storage, 64), mode: str(j.mode, 16),
    compress: str(j.compress, 8), all: !!Number(j.all ?? 0), vmid: str(j.vmid, 300), pool: str(j.pool, 64), exclude: str(j.exclude, 300), node: str(j.node, 64),
  }));
}

export function normPveGuests(resources) {
  return arr(resources).filter((r) => r && (r.type === 'qemu' || r.type === 'lxc') && !Number(r.template) && num(r.vmid) !== null)
    .map((r) => ({ vmid: num(r.vmid), name: str(r.name, 80) || `${r.vmid}`, type: r.type === 'lxc' ? 'ct' : 'vm', node: str(r.node, 64) }));
}
export const normPveNodes = (resources) => arr(resources).filter((r) => r?.type === 'node' && r.status === 'online' && typeof r.node === 'string').map((r) => r.node);

/** Contenu « backup » des stockages → par vmid : dernier point, nombre, taille, vérification (stockages PBS). */
export function normPveContent(items) {
  const m = new Map();
  for (const v of arr(items)) {
    const vmid = num(v?.vmid); const ct = num(v?.ctime);
    if (vmid === null || ct === null) continue;
    const e = m.get(vmid) ?? { count: 0, newest: -1, sizeBytes: null, verifyState: 'na', lastSuccessAt: null };
    e.count += 1;
    const vs = v.verification?.state;
    if (vs !== 'failed') e.lastSuccessAt = maxIso(e.lastSuccessAt, iso(ct));
    if (ct > e.newest) { e.newest = ct; e.sizeBytes = num(v.size); e.verifyState = vs === 'ok' ? 'ok' : vs === 'failed' ? 'failed' : v.verification !== undefined ? 'none' : 'na'; }
    m.set(vmid, e);
  }
  return m;
}

export function normPveTasks(tasks, node) {
  const out = [];
  for (const t of arr(tasks)) {
    if (t?.type !== 'vzdump' || typeof t.upid !== 'string') continue;
    const started = num(t.starttime); const ended = num(t.endtime); const raw = str(t.status, 500);
    const running = ended === null && !raw;
    const status = running ? 'running' : raw === 'OK' ? 'ok' : raw.startsWith('WARNINGS') ? 'warning' : 'failed';
    const vmid = num(t.id);
    out.push({ jobId: t.upid, kind: 'backup', status, source: 'pve', store: null, node: str(t.node ?? node, 64), assetId: vmid !== null ? String(vmid) : null, startedAt: iso(started), endedAt: iso(ended), durationSec: started !== null && ended !== null ? Math.max(0, ended - started) : null, error: status === 'ok' || status === 'running' ? null : raw });
  }
  return out;
}

/** Assemble les assets PVE : un par invité, jamais sauvegardé s'il n'a aucun point (ou est listé « not-backed-up »). */
export function buildPveAssets(guests, content, tasks, notBackedUp = []) {
  const unprotected = new Set(arr(notBackedUp).map((n) => num(n?.vmid)).filter((n) => n !== null));
  const latest = new Map();
  for (const j of tasks) if (j.assetId && j.status !== 'running' && j.startedAt) { const p = latest.get(j.assetId); if (!p || Date.parse(j.startedAt) > Date.parse(p.startedAt)) latest.set(j.assetId, j); }
  return guests.map((g) => {
    const c = content.get(g.vmid); const j = latest.get(String(g.vmid));
    return {
      assetId: String(g.vmid), assetType: g.type, name: `${g.name} (${g.vmid})`, source: 'pve', store: null, node: g.node, unprotected: unprotected.has(g.vmid) && !c,
      restorePoints: c?.count ?? 0, sizeBytes: c?.sizeBytes ?? null, lastSuccessAt: c?.lastSuccessAt ?? null,
      lastRunAt: j?.startedAt ?? c?.lastSuccessAt ?? null, lastRunStatus: j ? j.status : (c ? 'ok' : null), verifyState: c?.verifyState ?? 'na', lastVerifyAt: null,
    };
  });
}

// ── TrueNAS ──────────────────────────────────────────────────────────────────────────────────────
const dateOf = (d) => (d && typeof d === 'object' && '$date' in d ? isoMs(d.$date) : typeof d === 'string' && !Number.isNaN(Date.parse(d)) ? new Date(d).toISOString() : null);
const TN_OK = new Set(['FINISHED', 'SUCCESS']);
const TN_BAD = new Set(['ERROR', 'FAILED', 'ABORTED']);

/** Réplications / CloudSync → assets (1 par tâche) + 1 job par dernière exécution terminée. Une tâche désactivée est ignorée. */
export function normTnTasks(kind, list) {
  const assets = []; const jobs = [];
  for (const t of arr(list)) {
    const id = num(t?.id);
    if (id === null || t.enabled === false) continue;
    const st = kind === 'replication' ? t.state : t.job;
    const raw = str(st?.state, 20).toUpperCase();
    const at = kind === 'replication' ? dateOf(st?.datetime) : dateOf(st?.time_finished) ?? dateOf(st?.time_started);
    const status = TN_OK.has(raw) ? 'ok' : TN_BAD.has(raw) ? 'failed' : null; // RUNNING/PENDING/WAITING : on ne conclut pas
    const name = str(t.name ?? t.description, 120) || `${kind} ${id}`;
    const assetId = `${kind}:${id}`;
    const error = status === 'failed' ? str(st?.error ?? st?.exception, 500) || raw : null;
    assets.push({ assetId, assetType: 'task', name, source: 'truenas', store: null, taskKind: kind, taskId: id, restorePoints: null, sizeBytes: null, lastSuccessAt: status === 'ok' ? at : null, lastRunAt: at, lastRunStatus: status, verifyState: 'na', lastVerifyAt: null });
    if (status && at) jobs.push({ jobId: `${assetId}@${Date.parse(at)}`, kind, status, source: 'truenas', store: null, assetId, startedAt: at, endedAt: at, durationSec: null, error });
  }
  return { assets, jobs };
}
