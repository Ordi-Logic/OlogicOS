// Normalisation des réponses Immich : on ne garde que des champs utiles et bornés (jamais de chemin disque ni de jeton).
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : null);
const arr = (v) => (Array.isArray(v) ? v : []);

export const serverOf = (about, version) => ({
  version: str(about?.version, 40) ?? (version && typeof version.major === 'number' ? `${version.major}.${version.minor}.${version.patch}` : null),
  build: str(about?.build, 80), nodejs: str(about?.nodejs, 40), ffmpeg: str(about?.ffmpeg, 40), licensed: about?.licensed === true,
});

export const storageOf = (s) => ({
  sizeBytes: num(s?.diskSizeRaw), usedBytes: num(s?.diskUseRaw), availableBytes: num(s?.diskAvailableRaw), usagePct: num(s?.diskUsagePercentage),
});

export const statisticsOf = (s) => ({
  photos: num(s?.photos) ?? 0, videos: num(s?.videos) ?? 0, usageBytes: num(s?.usage) ?? 0,
  users: arr(s?.usageByUser).slice(0, 100).map((u) => ({
    userId: str(u.userId, 40), name: str(u.userName), photos: num(u.photos) ?? 0, videos: num(u.videos) ?? 0, usageBytes: num(u.usage) ?? 0, quotaBytes: num(u.quotaSizeInBytes),
  })),
});

export const jobsOf = (j) => Object.entries(j && typeof j === 'object' ? j : {}).slice(0, 40).map(([name, v]) => {
  const c = v?.jobCounts ?? {};
  return {
    name, active: num(c.active) ?? 0, waiting: num(c.waiting) ?? 0, failed: num(c.failed) ?? 0, delayed: num(c.delayed) ?? 0, paused: num(c.paused) ?? 0,
    isActive: v?.queueStatus?.isActive === true, isPaused: v?.queueStatus?.isPaused === true,
  };
});

export const albumsOf = (a) => arr(a).slice(0, 500).map((x) => ({
  id: str(x.id, 40), name: str(x.albumName), assetCount: num(x.assetCount) ?? 0, shared: x.shared === true,
  owner: str(x.owner?.name), sharedWith: arr(x.albumUsers).length, updatedAt: str(x.updatedAt, 40),
}));

export const usersOf = (u) => arr(u).slice(0, 500).map((x) => ({
  id: str(x.id, 40), name: str(x.name), email: str(x.email, 254), isAdmin: x.isAdmin === true, status: str(x.status, 20), quotaBytes: num(x.quotaSizeInBytes), usageBytes: num(x.quotaUsageInBytes),
}));

export const librariesOf = (l) => arr(l).slice(0, 200).map((x) => ({
  id: str(x.id, 40), name: str(x.name), assetCount: num(x.assetCount) ?? 0, importPaths: arr(x.importPaths).length, refreshedAt: str(x.refreshedAt, 40),
}));

export const assetsOf = (body, max = 25) => arr(body?.assets?.items).slice(0, max).map((x) => ({
  id: str(x.id, 40), type: str(x.type, 10), fileName: str(x.originalFileName), takenAt: str(x.fileCreatedAt, 40), favorite: x.isFavorite === true,
}));
