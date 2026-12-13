// Normalisation pure des réponses Jellyfin. Tous les champs sont optionnels côté Jellyfin : on tolère les valeurs
// absentes et on ne remonte que des champs bornés (jamais d'URL, de jeton, de chemin disque ni de message d'erreur brut).
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : null);
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';
const round1 = (n) => Math.round(n * 10) / 10;
const GUID = /^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;
const guid = (v) => (typeof v === 'string' && GUID.test(v) ? v.replace(/-/g, '').toLowerCase() : null);

/** Jellyfin : 10 000 ticks = 1 ms. */
export const TICKS_PER_MS = 10_000;
export const ticksToMs = (t) => { const n = num(t); return n === null || n < 0 ? null : Math.round(n / TICKS_PER_MS); };

/** Pourcentage de lecture borné [0, 100] (entier) ; null si la durée est inconnue. */
export function progressPct(positionTicks, runTimeTicks) {
  const pos = num(positionTicks); const dur = num(runTimeTicks);
  if (pos === null || !dur || dur <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((pos / dur) * 100)));
}

/** IP privée / loopback / lien-local (IPv4 et IPv6, y compris ::ffff:a.b.c.d). null si inconnue. */
export function isLocalAddress(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let a = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(a)) {
    const [p, q] = a.replace(/:\d+$/, '').split('.').map(Number);
    return p === 10 || p === 127 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254);
  }
  if (a === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a)) return true;
  return a.includes(':') ? false : null;
}

export function resolutionLabel(width, height) {
  const w = num(width); const h = num(height);
  if (!w && !h) return null;
  if ((w ?? 0) >= 3200 || (h ?? 0) >= 2000) return '4K';
  if ((w ?? 0) >= 1800 || (h ?? 0) >= 1000) return '1080p';
  if ((w ?? 0) >= 1200 || (h ?? 0) >= 700) return '720p';
  return 'SD';
}

const HW_NONE = /^(none|software|)$/i;
/**
 * Mode de lecture d'après `PlayState.PlayMethod` et `TranscodingInfo` :
 *  - directplay ; directstream (remux, ou transcodage audio seul : `IsVideoDirect`) ;
 *  - transcode-hw si `HardwareAccelerationType` (vaapi, nvenc, qsv…) ; sinon transcode-cpu.
 */
export function playbackMode(playMethod, ti) {
  const m = String(playMethod ?? '').toLowerCase();
  const hasTi = ti && typeof ti === 'object';
  const method = m || (hasTi ? 'transcode' : 'directplay');
  if (method === 'directplay') return { mode: 'directplay', hw: false, hwType: null };
  if (method === 'directstream') return { mode: 'directstream', hw: false, hwType: null };
  if (hasTi && ti.IsVideoDirect === true) return { mode: 'directstream', hw: false, hwType: null };
  const hwType = hasTi ? str(ti.HardwareAccelerationType, 30) : null;
  const hw = Boolean(hwType) && !HW_NONE.test(hwType);
  return { mode: hw ? 'transcode-hw' : 'transcode-cpu', hw, hwType: hw ? hwType.toUpperCase() : null };
}

const pick = (streams, type) => {
  const l = streams.filter((s) => String(s?.Type ?? '').toLowerCase() === type);
  return l.find((s) => s.IsDefault === true) ?? l[0] ?? null;
};
const KINDS = { Movie: 'movie', Episode: 'episode', Series: 'show', Audio: 'track', MusicAlbum: 'album', MusicVideo: 'other' };
const kindOf = (t) => KINDS[t] ?? 'other';
const code = (item) => {
  const s = num(item.ParentIndexNumber); const e = num(item.IndexNumber);
  return item.Type === 'Episode' && s !== null && e !== null ? `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}` : null;
};
/** Identifiant dont on sert la jaquette : série pour un épisode, album pour une piste, sinon l'élément. */
const artIdOf = (item) => guid(item.Type === 'Episode' ? item.SeriesId ?? item.Id : item.Type === 'Audio' ? item.AlbumId ?? item.Id : item.Id);

const STATES = { playing: 'playing', paused: 'paused' };

/** Session avec lecture en cours (le filtre `NowPlayingItem` est appliqué par l'appelant via `activeSessions`). */
export function sessionOf(s) {
  const item = s.NowPlayingItem ?? {};
  const ti = s.TranscodingInfo && typeof s.TranscodingInfo === 'object' ? s.TranscodingInfo : null;
  const ps = s.PlayState ?? {};
  const { mode, hw, hwType } = playbackMode(ps.PlayMethod, ti);
  const source = arr(item.MediaSources)[0] ?? {};
  const streams = arr(source.MediaStreams).length ? arr(source.MediaStreams) : arr(item.MediaStreams);
  const v = pick(streams, 'video'); const a = pick(streams, 'audio');
  const kind = kindOf(item.Type);
  const bps = num(ti?.Bitrate) ?? num(source.Bitrate) ?? 0;
  const transcoding = mode === 'transcode-hw' || mode === 'transcode-cpu';
  const videoDirect = !ti || ti.IsVideoDirect === true || mode === 'directplay';
  const audioDirect = !ti || ti.IsAudioDirect === true || mode === 'directplay';
  const reasons = arr(ti?.TranscodeReasons).map((r) => str(r, 60)).filter(Boolean).slice(0, 6);
  const local = isLocalAddress(s.RemoteEndPoint);
  return {
    id: str(s.Id, 64),
    user: str(s.UserName, 80) ?? '—',
    kind,
    title: kind === 'episode' ? str(item.SeriesName) ?? str(item.Name) : kind === 'track' ? str(item.Artists?.[0] ?? item.AlbumArtist) ?? str(item.Name) : str(item.Name),
    subtitle: kind === 'episode' || kind === 'track' ? str(item.Name) : null,
    code: code(item),
    year: num(item.ProductionYear),
    quality: resolutionLabel(v?.Width ?? item.Width, v?.Height ?? item.Height),
    artId: artIdOf(item),
    progressPct: progressPct(ps.PositionTicks, item.RunTimeTicks),
    positionMs: ticksToMs(ps.PositionTicks), durationMs: ticksToMs(item.RunTimeTicks),
    state: ps.IsPaused === true ? 'paused' : STATES.playing,
    device: { client: str(s.Client, 80), name: str(s.DeviceName, 80), ip: str(s.RemoteEndPoint, 64), local },
    stream: {
      mode, hw, hwType,
      video: { decision: videoDirect ? 'directplay' : 'transcode', from: str(v?.Codec, 20), to: transcoding && ti ? str(ti.VideoCodec, 20) ?? str(v?.Codec, 20) : str(v?.Codec, 20), width: num(ti?.Width ?? v?.Width), height: num(ti?.Height ?? v?.Height) },
      audio: { decision: audioDirect ? 'directplay' : 'transcode', from: str(a?.Codec, 20), to: transcoding && ti ? str(ti.AudioCodec, 20) ?? str(a?.Codec, 20) : str(a?.Codec, 20), channels: num(ti?.AudioChannels ?? a?.Channels) },
      mbps: round1(bps / 1_000_000), fps: ti ? num(ti.Framerate) : null, reasons,
    },
  };
}

export const activeSessions = (list) => arr(list).filter((s) => s && typeof s === 'object' && s.NowPlayingItem && typeof s.NowPlayingItem === 'object');

export function countsOf(sessions) {
  const c = { total: sessions.length, directPlay: 0, directStream: 0, transcodeHw: 0, transcodeCpu: 0, transcode: 0, paused: 0 };
  for (const s of sessions) {
    if (s.stream.mode === 'directplay') c.directPlay += 1;
    else if (s.stream.mode === 'directstream') c.directStream += 1;
    else if (s.stream.mode === 'transcode-hw') c.transcodeHw += 1;
    else c.transcodeCpu += 1;
    if (s.state === 'paused') c.paused += 1;
  }
  c.transcode = c.transcodeHw + c.transcodeCpu;
  return c;
}

export function bandwidthOf(sessions) {
  let local = 0; let remote = 0;
  for (const s of sessions) { if (s.device.local === false) remote += s.stream.mbps; else local += s.stream.mbps; }
  return { totalMbps: round1(local + remote), localMbps: round1(local), remoteMbps: round1(remote) };
}

export function serverOf(info) {
  return {
    name: str(info.ServerName, 80), version: str(info.Version, 60), os: str(info.OperatingSystemDisplayName ?? info.OperatingSystem, 80),
    architecture: str(info.SystemArchitecture, 30), id: str(info.Id, 64),
    pendingRestart: info.HasPendingRestart === undefined ? null : bool(info.HasPendingRestart),
    updateFlag: bool(info.HasUpdateAvailable),
  };
}

/** Jellyfin n'expose plus de signal fiable : `HasUpdateAvailable` (déprécié) est la seule source locale. */
export const updateOf = (info) => ({ available: bool(info?.HasUpdateAvailable), version: null });

export function libraryCountsOf(c) {
  return {
    movies: num(c?.MovieCount), series: num(c?.SeriesCount), episodes: num(c?.EpisodeCount),
    albums: num(c?.AlbumCount), songs: num(c?.SongCount), artists: num(c?.ArtistCount),
  };
}

export function foldersOf(list) {
  return arr(list).map((f) => ({
    id: guid(f.ItemId), name: str(f.Name, 100), type: str(f.CollectionType, 30) ?? 'mixed',
    refreshing: f.RefreshStatus !== undefined && !/^(idle|none)$/i.test(String(f.RefreshStatus)),
    progress: num(f.RefreshProgress),
  }));
}

export function itemOf(m) {
  const kind = kindOf(m.Type);
  return {
    id: guid(m.Id), kind,
    title: kind === 'episode' ? str(m.SeriesName) ?? str(m.Name) : str(m.Name),
    subtitle: kind === 'episode' ? str(m.Name) : kind === 'album' ? str(m.AlbumArtist) : null,
    code: code(m), year: num(m.ProductionYear), quality: resolutionLabel(m.Width, m.Height),
    addedAt: typeof m.DateCreated === 'string' && !Number.isNaN(Date.parse(m.DateCreated)) ? new Date(m.DateCreated).toISOString() : null,
    artId: artIdOf(m),
  };
}

export const itemsOf = (c, limit = 12) => arr(c?.Items).map(itemOf).filter((i) => i.id && i.title).slice(0, limit);

const KEY_TASKS = new Set(['RefreshLibrary', 'DeleteCacheFiles', 'CleanCache', 'ExtractChapterImages']);
export function tasksOf(list) {
  return arr(list).map((t) => {
    const r = t.LastExecutionResult && typeof t.LastExecutionResult === 'object' ? t.LastExecutionResult : null;
    return {
      id: guid(t.Id), key: str(t.Key, 60), name: str(t.Name, 100), category: str(t.Category, 60), description: str(t.Description, 300),
      state: str(t.State, 20) ?? 'Idle', progress: num(t.CurrentProgressPercentage), important: KEY_TASKS.has(t.Key),
      last: r ? { status: str(r.Status, 20), startedAt: str(r.StartTimeUtc, 40), endedAt: str(r.EndTimeUtc, 40) } : null,
    };
  }).filter((t) => t.id);
}

export { arr, num };
