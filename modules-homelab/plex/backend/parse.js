// Normalisation pure des réponses Plex (`MediaContainer` JSON). Tous les champs sont optionnels côté Plex :
// on tolère les valeurs absentes et on ne remonte que des champs bornés (pas d'URL de jeton, pas d'avatar plex.tv).
const arr = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : null);
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';
const round1 = (n) => Math.round(n * 10) / 10;
const HW_RE = /(nvenc|nvdec|cuvid|vaapi|qsv|videotoolbox|amf|v4l2|-hw\b|\bhw\b)/i;
const HDR_TRC = new Set(['smpte2084', 'arib-std-b67']);

export function resolutionLabel(media, stream) {
  const r = String(media?.videoResolution ?? '').toLowerCase();
  const base = r === '4k' ? '4K' : /^\d+$/.test(r) ? `${r}p` : r === 'sd' ? 'SD' : null;
  if (!base) return null;
  const hdr = stream && (HDR_TRC.has(String(stream.colorTrc ?? '').toLowerCase()) || bool(stream.DOVIPresent) || /hdr|dolby vision/i.test(String(stream.displayTitle ?? '')));
  return hdr ? `${base} HDR` : base;
}

/**
 * Mode de lecture :
 *  - directplay : aucune session de transcodage ;
 *  - directstream : vidéo copiée (audio éventuellement transcodé) ;
 *  - transcode-hw / transcode-cpu : vidéo transcodée (accélération matérielle détectée via les champs transcodeHw*).
 */
export function playbackMode(ts) {
  if (!ts || typeof ts !== 'object') return { mode: 'directplay', hw: false };
  const vd = String(ts.videoDecision ?? '').toLowerCase();
  if (vd !== 'transcode') return { mode: vd === 'copy' || ts.audioDecision === 'transcode' ? 'directstream' : 'directplay', hw: false };
  const hw = bool(ts.transcodeHwFullPipeline) || Boolean(str(ts.transcodeHwEncoding)) || Boolean(str(ts.transcodeHwDecoding))
    || HW_RE.test(`${ts.transcodeHwEncodingTitle ?? ''} ${ts.transcodeHwDecodingTitle ?? ''} ${ts.videoDecoder ?? ''} ${ts.videoEncoder ?? ''}`);
  return { mode: hw ? 'transcode-hw' : 'transcode-cpu', hw };
}

const STATES = new Set(['playing', 'paused', 'buffering']);

export function sessionOf(m) {
  const media = arr(m.Media)[0] ?? {};
  const streams = arr(arr(media.Part)[0]?.Stream);
  const vstream = streams.find((s) => Number(s.streamType) === 1);
  const ts = m.TranscodeSession && typeof m.TranscodeSession === 'object' ? m.TranscodeSession : null;
  const { mode, hw } = playbackMode(ts);
  const kind = m.type === 'episode' ? 'episode' : m.type === 'movie' ? 'movie' : m.type === 'track' ? 'track' : 'other';
  const season = num(m.parentIndex); const ep = num(m.index);
  const code = kind === 'episode' && season !== null && ep !== null ? `S${String(season).padStart(2, '0')}E${String(ep).padStart(2, '0')}` : null;
  const duration = num(m.duration); const offset = num(m.viewOffset);
  const player = m.Player ?? {};
  const kbps = num(m.Session?.bandwidth) ?? 0;
  const thumb = kind === 'episode' ? (m.grandparentThumb ?? m.thumb) : kind === 'track' ? (m.parentThumb ?? m.thumb) : m.thumb;
  const state = String(player.state ?? '').toLowerCase();
  return {
    id: str(m.Session?.id ?? m.sessionKey, 128),
    key: str(m.sessionKey, 64),
    user: str(m.User?.title, 80) ?? '—',
    kind,
    title: kind === 'episode' ? str(m.grandparentTitle) ?? str(m.title) : kind === 'track' ? str(m.grandparentTitle) ?? str(m.title) : str(m.title),
    subtitle: kind === 'episode' || kind === 'track' ? str(m.title) : null,
    code, year: num(m.year),
    quality: resolutionLabel(media, vstream),
    thumb: typeof thumb === 'string' && /^\/(library|photo)\/[A-Za-z0-9/_.:-]+$/.test(thumb) && !thumb.includes('..') ? thumb : null,
    progressPct: duration && offset !== null ? Math.max(0, Math.min(100, Math.round((offset / duration) * 100))) : null,
    positionMs: offset, durationMs: duration,
    state: STATES.has(state) ? state : 'playing',
    device: { product: str(player.product, 80), platform: str(player.platform, 80), title: str(player.title, 80), ip: str(player.address, 64), local: player.local === undefined ? null : bool(player.local) },
    stream: {
      mode, hw,
      video: { decision: str(ts?.videoDecision, 20) ?? 'directplay', from: str(ts?.sourceVideoCodec ?? media.videoCodec, 20), to: ts ? str(ts.videoCodec, 20) : str(media.videoCodec, 20), width: num(ts?.width ?? media.width), height: num(ts?.height ?? media.height) },
      audio: { decision: str(ts?.audioDecision, 20) ?? 'directplay', from: str(ts?.sourceAudioCodec ?? media.audioCodec, 20), to: ts ? str(ts.audioCodec, 20) : str(media.audioCodec, 20), channels: num(ts?.audioChannels ?? media.audioChannels) },
      mbps: round1(kbps / 1000), speed: ts ? num(ts.speed) : null,
    },
  };
}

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

export function serverOf(root) {
  return {
    name: str(root.friendlyName, 80), version: str(root.version, 60), platform: str(root.platform, 60), platformVersion: str(root.platformVersion, 80),
    plexPass: root.myPlexSubscription === undefined ? null : bool(root.myPlexSubscription),
    remoteAccess: root.myPlexMappingState === undefined && root.myPlex === undefined ? null : root.myPlexMappingState === 'mapped',
    signedIn: root.myPlex === undefined ? null : bool(root.myPlex),
  };
}

const core = (v) => String(v ?? '').split('-')[0];
/** Mise à jour disponible si une release différente de la version installée est proposée (et pas déjà « installed »). */
export function updateOf(c, installed) {
  const rel = arr(c?.Release).find((r) => r && r.version && core(r.version) !== core(installed) && !/^(installed|none)$/i.test(String(r.state ?? '')));
  return { available: Boolean(rel), version: rel ? str(rel.version, 60) : null, checkedAt: num(c?.checkedAt) };
}

export function libraryOf(d, totals = {}) {
  const id = str(d.key, 20);
  return { id, title: str(d.title, 100), type: str(d.type, 20), count: totals[id]?.count ?? null, episodes: totals[id]?.episodes ?? null, refreshing: bool(d.refreshing), scannedAt: num(d.scannedAt) ? new Date(num(d.scannedAt) * 1000).toISOString() : null };
}

export function mediaOf(m) {
  const media = arr(m.Media)[0] ?? {};
  const kind = m.type === 'episode' ? 'episode' : m.type === 'movie' ? 'movie' : m.type === 'album' ? 'album' : m.type === 'show' ? 'show' : m.type === 'artist' ? 'artist' : 'other';
  const thumb = kind === 'episode' ? (m.grandparentThumb ?? m.thumb) : m.thumb;
  return {
    id: str(m.ratingKey, 20), kind, title: kind === 'episode' ? str(m.grandparentTitle) ?? str(m.title) : str(m.title),
    subtitle: kind === 'episode' ? str(m.title) : kind === 'album' ? str(m.parentTitle) : null,
    code: kind === 'episode' && num(m.parentIndex) !== null && num(m.index) !== null ? `S${String(m.parentIndex).padStart(2, '0')}E${String(m.index).padStart(2, '0')}` : null,
    year: num(m.year), quality: resolutionLabel(media, null),
    addedAt: num(m.addedAt) ? new Date(num(m.addedAt) * 1000).toISOString() : null,
    thumb: typeof thumb === 'string' && /^\/(library|photo)\/[A-Za-z0-9/_.:-]+$/.test(thumb) && !thumb.includes('..') ? thumb : null,
  };
}

export function resourcesOf(c) {
  const last = arr(c?.StatisticsResources).at(-1);
  if (!last) return null;
  const pct = (v) => { const n = num(v); return n === null ? null : round1(n); };
  return { hostCpu: pct(last.hostCpuUtilization), hostMem: pct(last.hostMemoryUtilization), procCpu: pct(last.processCpuUtilization), procMem: pct(last.processMemoryUtilization) };
}

export function butlerOf(c) {
  return arr(c?.ButlerTasks?.ButlerTask ?? c?.ButlerTask).map((t) => ({ name: str(t.name, 60), title: str(t.title, 100), description: str(t.description, 300), interval: num(t.interval), enabled: t.enabled === undefined ? null : bool(t.enabled) }));
}

/** Résultats de `/hubs/search` aplatis (films, séries, épisodes, artistes, albums). */
export function searchOf(c, limit = 10) {
  const seen = new Set(); const out = [];
  for (const hub of arr(c?.Hub)) {
    for (const m of arr(hub.Metadata)) {
      const item = mediaOf(m);
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key) || !item.title) continue;
      seen.add(key); out.push(item);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export { arr, num };
