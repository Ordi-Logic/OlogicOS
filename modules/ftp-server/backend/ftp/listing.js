/** Formats de listing FTP : LIST (Unix `ls -l`) et MLSD/MLST (RFC 3659). Les noms sont émis en UTF-8. */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n) => String(n).padStart(2, '0');
const when = (d) => { const t = d ? new Date(d) : null; return t && !Number.isNaN(t.getTime()) ? t : new Date(0); };

export function unixLine(e, now = new Date()) {
  const t = when(e.modifiedAt);
  const recent = Math.abs(now - t) < 182 * 86_400_000;
  const date = `${MON[t.getUTCMonth()]} ${String(t.getUTCDate()).padStart(2, ' ')} ${recent ? `${p2(t.getUTCHours())}:${p2(t.getUTCMinutes())}` : ` ${t.getUTCFullYear()}`}`;
  const w = e.level === 'write';
  const mode = e.type === 'dir' ? (w ? 'drwxr-xr-x' : 'dr-xr-xr-x') : (w ? '-rw-r--r--' : '-r--r--r--');
  return `${mode} 1 ftp ftp ${String(e.type === 'dir' ? 4096 : Number(e.size) || 0).padStart(12, ' ')} ${date} ${e.name}`;
}

export const mdtm = (d) => { const t = when(d); return `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}${p2(t.getUTCHours())}${p2(t.getUTCMinutes())}${p2(t.getUTCSeconds())}`; };

export function factsLine(e, name = e.name) {
  const w = e.level === 'write';
  const perm = e.type === 'dir' ? (w ? 'celmpdf' : 'el') : (w ? 'rawdf' : 'r');
  const f = [`type=${e.type === 'dir' ? 'dir' : 'file'}`];
  if (e.type !== 'dir') f.push(`size=${Number(e.size) || 0}`);
  if (e.modifiedAt) f.push(`modify=${mdtm(e.modifiedAt)}`);
  f.push(`perm=${perm}`);
  return `${f.join(';')}; ${name}`;
}

export const sortEntries = (list) => [...list].sort((a, b) => (a.type === b.type ? 0 : a.type === 'dir' ? -1 : 1) || a.name.localeCompare(b.name));
