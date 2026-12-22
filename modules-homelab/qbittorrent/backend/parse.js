// Normalisation de `sync/maindata` (fusion incrémentale) vers un snapshot sans secret.
export const arr = (v) => (Array.isArray(v) ? v : []);
export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const n0 = (v) => num(v) ?? 0;

export const DL_STATES = new Set(['downloading', 'metaDL', 'forcedMetaDL', 'stalledDL', 'queuedDL', 'forcedDL', 'allocating', 'checkingDL']);
export const UP_STATES = new Set(['uploading', 'stalledUP', 'queuedUP', 'forcedUP', 'checkingUP']);
export const PAUSED_STATES = new Set(['pausedDL', 'pausedUP', 'stoppedDL', 'stoppedUP']);
export const ERROR_STATES = new Set(['error', 'missingFiles']);
const CHECKING = new Set(['checkingUP', 'checkingDL', 'checkingResumeData']);
export const ETA_INFINITE = 8_640_000;

export const createStore = () => ({ rid: 0, torrents: new Map(), categories: {}, tags: new Set(), server: {}, fullAt: 0 });

/** Applique une réponse `sync/maindata` (complète ou différentielle) au store. */
export function applyMaindata(store, d, now = Date.now()) {
  if (d.full_update) { store.torrents.clear(); store.categories = {}; store.tags = new Set(); store.server = {}; store.fullAt = now; }
  if (typeof d.rid === 'number') store.rid = d.rid;
  for (const [h, t] of Object.entries(d.torrents ?? {})) store.torrents.set(h, { ...(store.torrents.get(h) ?? {}), ...t, hash: h });
  for (const h of arr(d.torrents_removed)) store.torrents.delete(h);
  for (const [name, c] of Object.entries(d.categories ?? {})) store.categories[name] = { ...(store.categories[name] ?? {}), ...c };
  for (const name of arr(d.categories_removed)) delete store.categories[name];
  for (const t of arr(d.tags)) store.tags.add(t);
  for (const t of arr(d.tags_removed)) store.tags.delete(t);
  Object.assign(store.server, d.server_state ?? {});
  return store;
}

const tagList = (v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);

export function torrentOf(t) {
  const state = String(t.state ?? 'unknown');
  const eta = num(t.eta);
  return {
    hash: String(t.hash), name: String(t.name ?? '').slice(0, 300), size: n0(t.size ?? t.total_size), progress: Math.min(Math.max(n0(t.progress), 0), 1), state,
    dlspeed: n0(t.dlspeed), upspeed: n0(t.upspeed), eta: eta === null || eta >= ETA_INFINITE ? null : eta, ratio: Math.round(n0(t.ratio) * 100) / 100,
    category: String(t.category ?? ''), tags: tagList(t.tags), savePath: String(t.save_path ?? t.content_path ?? ''),
    numSeeds: n0(t.num_seeds), numLeechs: n0(t.num_leechs), numComplete: n0(t.num_complete), numIncomplete: n0(t.num_incomplete),
    addedOn: num(t.added_on) ? t.added_on : null, completionOn: num(t.completion_on) && t.completion_on > 0 ? t.completion_on : null,
    downloaded: n0(t.downloaded), uploaded: n0(t.uploaded), tracker: typeof t.tracker === 'string' ? t.tracker.slice(0, 200) : '',
  };
}

export const isDownloading = (t) => DL_STATES.has(t.state);
export const isSeeding = (t) => UP_STATES.has(t.state);
export const isPaused = (t) => PAUSED_STATES.has(t.state);
export const isErrored = (t) => ERROR_STATES.has(t.state);
export const isCompleted = (t) => t.progress >= 1 || UP_STATES.has(t.state) || t.state === 'pausedUP' || t.state === 'stoppedUP';
export const isActive = (t) => t.dlspeed > 0 || t.upspeed > 0;

export function countsOf(list) {
  const c = { total: list.length, downloading: 0, seeding: 0, completed: 0, paused: 0, active: 0, errored: 0, checking: 0 };
  for (const t of list) {
    if (isDownloading(t)) c.downloading += 1;
    if (isSeeding(t)) c.seeding += 1;
    if (isCompleted(t)) c.completed += 1;
    if (isPaused(t)) c.paused += 1;
    if (isActive(t)) c.active += 1;
    if (isErrored(t)) c.errored += 1;
    if (CHECKING.has(t.state)) c.checking += 1;
  }
  return c;
}

const CONNECTION = new Set(['connected', 'firewalled', 'disconnected']);
export function serverOf(s) {
  return {
    dlSpeed: n0(s.dl_info_speed), upSpeed: n0(s.up_info_speed), dlData: n0(s.dl_info_data), upData: n0(s.up_info_data),
    dlLimit: n0(s.dl_rate_limit), upLimit: n0(s.up_rate_limit), altSpeed: s.use_alt_speed_limits === true,
    connectionStatus: CONNECTION.has(s.connection_status) ? s.connection_status : 'disconnected',
    dhtNodes: n0(s.dht_nodes), freeSpace: num(s.free_space_on_disk), ratio: Number.isFinite(Number.parseFloat(s.global_ratio)) ? Number.parseFloat(s.global_ratio) : null,
  };
}

/** Filtre MCP / UI : all | downloading | seeding | paused | errored. */
export function matches(t, filter) {
  switch (filter) {
    case 'downloading': return isDownloading(t);
    case 'seeding': return isSeeding(t);
    case 'paused': return isPaused(t);
    case 'errored': return isErrored(t);
    default: return true;
  }
}

export function buildSnapshot(store, now) {
  const torrents = [...store.torrents.values()].map(torrentOf);
  const server = serverOf(store.server);
  const top = torrents.filter(isDownloading).sort((a, b) => b.dlspeed - a.dlspeed).slice(0, 3)
    .map((t) => ({ hash: t.hash, name: t.name, progress: t.progress, dlspeed: t.dlspeed, eta: t.eta }));
  return {
    ts: new Date(now).toISOString(),
    status: server.connectionStatus === 'connected' ? 'ok' : 'degraded',
    server, counts: countsOf(torrents), torrents, top,
    categories: Object.fromEntries(Object.entries(store.categories).map(([k, v]) => [k, String(v?.savePath ?? '')])),
    tags: [...store.tags].sort(),
  };
}
