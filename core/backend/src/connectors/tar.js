// Archive tar (ustar) minimale en mémoire, pour écrire quelques fichiers dans un conteneur (`putArchive`). Fichiers à plat uniquement.
const NAME_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const BLOCK = 512;
const MAX_FILES = 16;
const MAX_BYTES = 1024 * 1024;

const octal = (n, len) => `${n.toString(8).padStart(len - 1, '0')}\0`;

function header(name, size, mode, mtime) {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, 100, 'ascii');
  h.write(octal(mode, 8), 100);
  h.write(octal(0, 8), 108); // uid
  h.write(octal(0, 8), 116); // gid
  h.write(octal(size, 12), 124);
  h.write(octal(mtime, 12), 136);
  h.write('        ', 148); // somme de contrôle calculée avec des espaces
  h.write('0', 156); // fichier ordinaire
  h.write('ustar\x0000', 257);
  h.write(octal(h.reduce((s, b) => s + b, 0), 7), 148);
  return h;
}

/** tarFiles([{ name, content, mode? }]) → Buffer. Lève `{ code: 'INVALID' }` sur un nom, un nombre ou une taille hors bornes. */
export function tarFiles(files, { now = Date.now() } = {}) {
  const bad = (what) => Object.assign(new Error(`archive invalide : ${what}`), { code: 'INVALID' });
  if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw bad('nombre de fichiers');
  const parts = [];
  let total = 0;
  for (const f of files) {
    if (typeof f?.name !== 'string' || !NAME_RE.test(f.name)) throw bad('nom');
    const data = Buffer.from(f.content ?? '');
    total += data.length;
    if (total > MAX_BYTES) throw bad('taille');
    const mode = Number.isInteger(f.mode) ? f.mode & 0o777 : 0o644;
    parts.push(header(f.name, data.length, mode, Math.floor(now / 1000)), data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}
