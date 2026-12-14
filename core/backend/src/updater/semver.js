import semver from 'semver';

const TAG = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,40})?$/;
export const isValidTag = (t) => typeof t === 'string' && t.length <= 60 && TAG.test(t) && semver.valid(t) !== null;
export const clean = (v) => semver.valid(semver.coerce(v, { includePrerelease: true })?.version ?? null) ?? null;

/** Type de changement de `current` vers `candidate` : 'major' | 'minor' | 'patch' | null (pas de montée). */
export function classify(current, candidate) {
  const a = semver.valid(current); const b = semver.valid(candidate);
  if (!a || !b || !semver.gt(b, a)) return null;
  const d = semver.diff(a, b);
  if (d === 'major' || d === 'premajor') return 'major';
  if (d === 'minor' || d === 'preminor') return 'minor';
  return 'patch'; // patch, prepatch, prerelease
}

/** Politique de mise à jour AUTOMATIQUE : un changement majeur n'est jamais appliqué sans `auto-all`. */
export function isEligible(mode, kind) {
  if (!kind) return false;
  if (mode === 'auto-all') return true;
  if (mode === 'auto-minor') return kind === 'patch' || kind === 'minor';
  if (mode === 'auto-patch') return kind === 'patch';
  return false;
}

/** Plus haute release éligible (ordre SemVer) : ni draft, ni prerelease en canal stable, tag valide. */
export function pickLatest(releases, { channel, current }) {
  const ok = releases
    .filter((r) => r && !r.draft && (channel === 'prerelease' || !r.prerelease) && isValidTag(r.tag_name))
    .map((r) => ({ r, v: semver.valid(r.tag_name) }))
    .filter(({ v }) => v && semver.gt(v, current))
    .sort((x, y) => semver.rcompare(x.v, y.v));
  return ok[0] ? { release: ok[0].r, version: ok[0].v } : null;
}

/** Fenêtre de maintenance [start, end[ en heure locale du fuseau donné ; gère le passage de minuit (22 → 5). */
export function inWindow(win, now = new Date(), timeZone = 'UTC') {
  if (!win?.enabled) return true;
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(now));
  const { startHour: s, endHour: e } = win;
  if (s === e) return true;
  return s < e ? h >= s && h < e : h >= s || h < e;
}
