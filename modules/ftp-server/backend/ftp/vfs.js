/**
 * Arbre virtuel d'un serveur FTP : un montage « racine » (chemin vide, facultatif) auquel se superposent des sous-montages.
 * Aucune E/S directe : chaque montage fournit `open()` → vue de stockage (`stat`, `listAll`, `read`, `write`, `mkdir`, `rename`, `remove`).
 * Le moteur ne connaît ni `ctx` ni le cœur.
 */
export class FtpError extends Error {
  constructor(code, reply) { super(code); this.name = 'FtpError'; this.code = code; this.reply = reply; }
}

// eslint-disable-next-line no-control-regex
const BAD = /[\x00-\x1f\x7f\\]/;
export const MAX_SEG = 255;

/**
 * Chemin client → segments absolus. `.` et `..` sont résolus lexicalement (jamais au-delà de la racine virtuelle) :
 * les segments transmis à un pilote ne contiennent donc jamais `..`. Refuse NUL/contrôle, `\\`, segment > 255 octets.
 */
export function resolvePath(cwd, arg) {
  const s = String(arg ?? '');
  if (s.length > 4096) throw new FtpError('INVALID', 501);
  const out = s.startsWith('/') ? [] : [...cwd];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { out.pop(); continue; }
    if (BAD.test(seg) || Buffer.byteLength(seg) > MAX_SEG) throw new FtpError('INVALID', 553);
    out.push(seg);
  }
  return out;
}

/** Chemin de montage (segments) : mêmes règles, sans `..`. */
export function mountSegments(p) {
  const parts = String(p ?? '').replaceAll('\\', '/').split('/').filter((x) => x !== '');
  for (const s of parts) if (s === '.' || s === '..' || BAD.test(s) || Buffer.byteLength(s) > MAX_SEG || /[. ]$/.test(s) || /[:*?"<>|]/.test(s)) return null;
  return parts;
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const startsWith = (a, p) => p.length <= a.length && p.every((x, i) => x === a[i]);
const dirEntry = (name, level, extra = {}) => ({ name, type: 'dir', size: 0, modifiedAt: null, level, ...extra });

/** @param {{ path: string[], level: 'read'|'write', open: () => Promise<any> }[]} mounts */
export function createTree(mounts) {
  const list = [...mounts].sort((a, b) => b.path.length - a.path.length);
  const find = (segs) => list.find((m) => startsWith(segs, m.path)) ?? null;
  const exact = (segs) => list.find((m) => segs.length > 0 && same(m.path, segs)) ?? null;
  /** Noms enfants issus des montages situés sous `segs` (montage exact ou dossier virtuel intermédiaire). */
  const kids = (segs) => {
    const k = new Map();
    for (const m of list) {
      if (m.path.length <= segs.length || !startsWith(m.path, segs)) continue;
      const name = m.path[segs.length];
      const e = k.get(name) ?? { mount: null };
      if (m.path.length === segs.length + 1) e.mount = m;
      k.set(name, e);
    }
    return k;
  };
  const relOf = (m, segs) => segs.slice(m.path.length).join('/');
  const rootLevel = () => find([])?.level ?? 'read';
  const isMissing = (e) => e?.code === 'NOT_FOUND' || e?.code === 'NOT_DIR';

  async function stat(segs) {
    if (segs.length === 0) return dirEntry('', rootLevel(), { virtual: !find([]) });
    const ex = exact(segs);
    if (ex) return dirEntry(segs.at(-1), ex.level, { mount: true });
    const m = find(segs);
    if (m) {
      try { return { ...(await (await m.open()).stat(relOf(m, segs))), level: m.level, name: segs.at(-1) }; } catch (e) {
        if (!isMissing(e)) throw e;
        if (kids(segs).size) return dirEntry(segs.at(-1), m.level, { virtual: true });
        throw e;
      }
    }
    if (kids(segs).size) return dirEntry(segs.at(-1), 'read', { virtual: true });
    throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
  }

  /** Contenu d'un dossier : entrées réelles + sous-montages (un montage masque l'entrée homonyme). */
  async function listDir(segs) {
    const m = find(segs);
    const k = kids(segs);
    let real = [];
    if (m) {
      try { real = (await (await m.open()).listAll(relOf(m, segs))).map((e) => ({ ...e, level: m.level })); } catch (e) { if (!(isMissing(e) && k.size)) throw e; }
    }
    const out = real.filter((e) => !k.has(e.name));
    for (const [name, v] of k) out.push(dirEntry(name, v.mount?.level ?? m?.level ?? 'read'));
    return out;
  }

  /** Cible modifiable d'un chemin : refuse la racine, un point de montage et un dossier intermédiaire de montage. */
  function target(segs, { allowMountParent = false } = {}) {
    if (segs.length === 0) throw new FtpError('ROOT', 550);
    if (exact(segs) || (!allowMountParent && kids(segs).size)) throw new FtpError('MOUNT_POINT', 550);
    const m = find(segs);
    if (!m) throw new FtpError('NO_MOUNT', 550);
    if (m.level !== 'write') throw new FtpError('READ_ONLY', 550);
    return { m, rel: relOf(m, segs) };
  }

  return {
    stat, listDir, kids, exact, find,
    /** Dossier parent d'un chemin à créer : doit relever d'un montage en écriture. */
    target,
    async handleOf(segs) { const m = find(segs); if (!m) throw new FtpError('NO_MOUNT', 550); return { h: await m.open(), rel: relOf(m, segs), level: m.level }; },
    /** Renommage : source et destination dans le même montage, jamais un point de montage. */
    rename(from, to) {
      const a = target(from); const b = target(to, { allowMountParent: false });
      if (a.m !== b.m) throw new FtpError('CROSS_MOUNT', 550);
      return { m: a.m, from: a.rel, to: b.rel };
    },
  };
}
