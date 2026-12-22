// Actions d'écriture / d'inspection. Toute entrée est validée (validate.js) avant d'atteindre qBittorrent ;
// aucun paramètre n'est interpolé dans un chemin (les chemins d'API sont des constantes).
import * as V from './validate.js';

const invalid = () => { throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' }); };

export async function addTorrents(api, body) {
  const urls = V.addUrls(body.urls);
  const files = V.torrentFiles(body.files);
  if (!urls.length && !files.length) invalid();
  const paused = body.paused === true;
  const category = V.category(body.category);
  const tags = V.tags(body.tags).join(',');
  const savepath = V.savePath(body.savePath);
  // `paused` (qBittorrent 4.x) et `stopped` (5.x) : l'ancien nom est ignoré par la version récente et inversement.
  await api.add({ urls, files, category: category || undefined, tags: tags || undefined, savepath: savepath || undefined, paused, stopped: paused });
  return { ok: true, added: urls.length + files.length };
}

const ENDPOINT = { recheck: 'recheck', reannounce: 'reannounce' };

/** pause | resume | recheck | reannounce | delete. `delete` exige `deleteFiles` booléen explicite ; `true` exige `confirm: true`. */
export async function control(api, action, hashesIn, { deleteFiles, confirm } = {}) {
  if (action === 'delete') {
    const hashes = V.hashes(hashesIn); // jamais « all » pour une suppression
    if (typeof deleteFiles !== 'boolean') invalid();
    if (deleteFiles && confirm !== true) invalid();
    await api.form('api/v2/torrents/delete', { hashes, deleteFiles });
    return { ok: true, count: hashes.length, deleteFiles };
  }
  const hashes = V.hashes(hashesIn, { allowAll: true });
  let endpoint = ENDPOINT[action];
  if (action === 'pause' || action === 'resume') {
    const ss = await api.stopStart(); // qBittorrent ≥ 5 (WebAPI ≥ 2.11) : stop/start
    endpoint = action === 'pause' ? (ss ? 'stop' : 'pause') : (ss ? 'start' : 'resume');
  }
  if (!endpoint) invalid();
  await api.form(`api/v2/torrents/${endpoint}`, { hashes });
  return { ok: true, count: hashes === 'all' ? 'all' : hashes.length };
}

export async function setCategory(api, hashesIn, categoryIn) {
  const hashes = V.hashes(hashesIn);
  await api.form('api/v2/torrents/setCategory', { hashes, category: V.category(categoryIn) });
  return { ok: true, count: hashes.length };
}

export async function setTags(api, mode, hashesIn, tagsIn) {
  const hashes = V.hashes(hashesIn);
  const tags = V.tags(tagsIn);
  if (!tags.length) invalid();
  await api.form(mode === 'remove' ? 'api/v2/torrents/removeTags' : 'api/v2/torrents/addTags', { hashes, tags: tags.join(',') });
  return { ok: true, count: hashes.length };
}

/** Turtle Mode : l'endpoint qBittorrent est une bascule pure ; on lit l'état et on ne bascule que si nécessaire (idempotent). */
export async function setAltSpeed(api, enabled) {
  if (enabled !== undefined && typeof enabled !== 'boolean') invalid();
  const read = async () => (await api.text('api/v2/transfer/speedLimitsMode')) === '1';
  const current = await read();
  if (enabled === undefined || enabled !== current) await api.form('api/v2/transfer/toggleSpeedLimitsMode', {});
  return { ok: true, altSpeed: await read() };
}

// ── Inspection d'un torrent ───────────────────────────────────────────────────────────────────
const s = (v, max = 300) => String(v ?? '').slice(0, max);
const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** Les URL de trackers privés embarquent souvent un passkey (chemin/requête) : on n'expose que l'origine. */
const trackerOrigin = (url) => { try { const u = new URL(url); return `${u.protocol}//${u.host}`; } catch { return s(url, 60).split(/[/?]/)[0]; } };
const TRACKER_STATUS = { 0: 'disabled', 1: 'notContacted', 2: 'working', 3: 'updating', 4: 'notWorking' };

export async function inspect(api, kind, hashIn) {
  const hash = V.hash(hashIn);
  switch (kind) {
    case 'properties': {
      const p = await api.json('api/v2/torrents/properties', { hash });
      return {
        savePath: s(p.save_path), creationDate: n(p.creation_date) || null, pieceSize: n(p.piece_size), piecesHave: n(p.pieces_have), piecesNum: n(p.pieces_num),
        totalSize: n(p.total_size), totalDownloaded: n(p.total_downloaded), totalUploaded: n(p.total_uploaded), shareRatio: Math.round(n(p.share_ratio) * 100) / 100,
        timeElapsed: n(p.time_elapsed), seedingTime: n(p.seeding_time), nbConnections: n(p.nb_connections), seeds: n(p.seeds), seedsTotal: n(p.seeds_total),
        peers: n(p.peers), peersTotal: n(p.peers_total), additionDate: n(p.addition_date) || null, completionDate: n(p.completion_date) > 0 ? p.completion_date : null,
        dlLimit: n(p.dl_limit), upLimit: n(p.up_limit), comment: s(p.comment, 500), isPrivate: p.is_private === true,
      };
    }
    case 'trackers': {
      const list = await api.json('api/v2/torrents/trackers', { hash });
      return (Array.isArray(list) ? list : Object.values(list)).slice(0, 100).map((t) => ({
        url: trackerOrigin(t.url), status: TRACKER_STATUS[t.status] ?? 'unknown', tier: typeof t.tier === 'number' ? t.tier : null,
        seeds: n(t.num_seeds), peers: n(t.num_peers), leeches: n(t.num_leeches), downloaded: n(t.num_downloaded), message: s(t.msg, 200),
      }));
    }
    case 'peers': { // endpoint réel : sync/torrentPeers (il n'existe pas de torrents/peers)
      const d = await api.json('api/v2/sync/torrentPeers', { hash, rid: 0 });
      return Object.values(d.peers ?? {}).slice(0, 200).map((p) => ({
        ip: s(p.ip, 64), port: n(p.port), client: s(p.client, 80), progress: Math.min(Math.max(n(p.progress), 0), 1), dlSpeed: n(p.dl_speed), upSpeed: n(p.up_speed),
        downloaded: n(p.downloaded), uploaded: n(p.uploaded), flags: s(p.flags, 20), connection: s(p.connection, 20), country: s(p.country_code, 4),
      }));
    }
    case 'files': {
      const list = await api.json('api/v2/torrents/files', { hash });
      return (Array.isArray(list) ? list : []).slice(0, 2000).map((f, i) => ({
        index: typeof f.index === 'number' ? f.index : i, name: s(f.name, 500), size: n(f.size), progress: Math.min(Math.max(n(f.progress), 0), 1), priority: n(f.priority), availability: n(f.availability),
      }));
    }
    default: return invalid();
  }
}
