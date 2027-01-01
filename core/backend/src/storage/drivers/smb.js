import { execFile as nodeExecFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { assertSafeHost } from '../../integrations/net-guard.js';
import { StorageError, toStorageError } from '../errors.js';
import { join, basename, dirname } from '../paths.js';
import { replaceViaBackup } from './replace.js';

const STATUS = [
  [/NT_STATUS_(OBJECT_NAME_NOT_FOUND|OBJECT_PATH_NOT_FOUND|NO_SUCH_FILE|NOT_FOUND)/, 'NOT_FOUND'],
  [/NT_STATUS_OBJECT_NAME_COLLISION/, 'EXISTS'],
  [/NT_STATUS_DIRECTORY_NOT_EMPTY/, 'NOT_EMPTY'],
  [/NT_STATUS_NOT_A_DIRECTORY/, 'NOT_DIR'],
  [/NT_STATUS_FILE_IS_A_DIRECTORY/, 'IS_DIR'],
  [/NT_STATUS_(LOGON_FAILURE|WRONG_PASSWORD|ACCOUNT_DISABLED|ACCOUNT_LOCKED_OUT|PASSWORD_EXPIRED)/, 'AUTH'],
  [/NT_STATUS_(ACCESS_DENIED|SHARING_VIOLATION)/, 'FORBIDDEN'],
  [/NT_STATUS_MEDIA_WRITE_PROTECTED/, 'READ_ONLY'],
  [/NT_STATUS_DISK_FULL/, 'QUOTA'],
  [/NT_STATUS_BAD_NETWORK_NAME/, 'NOT_CONFIGURED'],
  [/NT_STATUS_IO_TIMEOUT/, 'TIMEOUT'],
  [/NT_STATUS_(HOST_UNREACHABLE|CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_DISCONNECTED|NETWORK_UNREACHABLE|UNSUCCESSFUL)/, 'CONNECT'],
];
const ANY_STATUS = /NT_STATUS_(?!OK)[A-Z_]+/;

/**
 * smbclient découpe la valeur de `-c` sur `;` sans tenir compte des guillemets, et `!` y ouvre un shell :
 * un nom contenant `;` ou `"` n'est JAMAIS inséré dans une commande. Les autres caractères refusés sont invalides en SMB.
 */
export function assertSmbPath(p) {
  // eslint-disable-next-line no-control-regex
  if (/[;"*?<>|:\\\x00-\x1f]/.test(p)) throw new StorageError('UNSUPPORTED');
  return p;
}

const LINE = /^ {2}(.+?) +([ADHSRNV]*) +(\d+) {2}(\w{3} \w{3} +\d+ \d{2}:\d{2}:\d{2} \d{4})\s*$/;
export function parseListing(out) {
  const rows = [];
  for (const line of out.split('\n')) {
    const m = LINE.exec(line);
    if (!m || m[1] === '.' || m[1] === '..') continue;
    const dir = m[2].includes('D');
    const date = new Date(`${m[4]} UTC`);
    rows.push({ name: m[1], type: dir ? 'dir' : 'file', size: dir ? null : Number(m[3]), modifiedAt: Number.isNaN(date.getTime()) ? null : date });
  }
  return rows;
}

const exec = (file, args, opts) => new Promise((resolve, reject) => {
  nodeExecFile(file, args, opts, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr })));
});
const line = (v) => { if (/[\r\n\0]/.test(v)) throw new StorageError('INVALID_INPUT'); return v; };

/**
 * SMB 2/3 via le binaire `smbclient` (paquet `smbclient`), appelé sans shell. Les identifiants passent par un fichier 0600
 * (jamais en argument de processus). Les contenus transitent par un fichier temporaire local.
 */
export async function create(cfg, deps = {}) {
  const host = String(cfg.host ?? '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/.test(host)) throw new StorageError('INVALID_TARGET');
  await assertSafeHost(host).catch((e) => { throw toStorageError(e); });
  const share = String(cfg.share ?? '');
  if (!share || /[/\;"*?<>|:\x00-\x1f]/.test(share) || share.startsWith('-')) throw new StorageError('NOT_CONFIGURED'); // eslint-disable-line no-control-regex
  const base = String(cfg.basePath ?? '').replaceAll('\\', '/').split('/').filter((s) => s && s !== '.');
  if (base.includes('..')) throw new StorageError('INVALID_INPUT');
  const root = assertSmbPath(base.join('/'));

  const work = await fs.mkdtemp(path.join(deps.tmpDir ?? os.tmpdir(), 'ologicos-smb-'));
  const authFile = path.join(work, 'auth');
  try {
    await fs.writeFile(authFile, `username = ${line(cfg.username || 'guest')}\npassword = ${line(cfg.password || '')}\n${cfg.domain ? `domain = ${line(cfg.domain)}\n` : ''}`, { mode: 0o600 });
  } catch (e) { await fs.rm(work, { recursive: true, force: true }); throw toStorageError(e); }

  const run = deps.execFile ?? exec;
  const remote = (p) => `/${join(root, assertSmbPath(p))}`;
  async function smb(command, { signal, timeout = 60_000 } = {}) {
    const args = [`//${host}/${share}`, '-A', authFile, '-p', String(Number(cfg.port) || 445), '-t', '15', '--option=client min protocol=SMB2', '-c', command];
    let out;
    try {
      out = await run('smbclient', args, { signal, timeout, maxBuffer: 32 * 1024 * 1024, env: { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, LC_ALL: 'C.UTF-8', TZ: 'UTC', HOME: work } });
    } catch (e) {
      if (signal?.aborted || e.name === 'AbortError') throw new StorageError('ABORTED');
      if (e.code === 'ENOENT') throw new StorageError('UNSUPPORTED'); // binaire absent
      if (e.killed) throw new StorageError('TIMEOUT');
      out = { stdout: e.stdout ?? '', stderr: e.stderr ?? '', failed: true };
    }
    const text = `${out.stdout}\n${out.stderr}`;
    // Selon la commande, smbclient signale un échec par son code de sortie ou seulement par un NT_STATUS dans sa sortie.
    const errorLine = text.split('\n').find((l) => !LINE.test(l) && ANY_STATUS.test(l));
    if (errorLine) throw new StorageError(STATUS.find(([re]) => re.test(errorLine))?.[1] ?? 'FAILED');
    if (out.failed) throw new StorageError('FAILED');
    return out.stdout;
  }

  const list = async (p) => {
    const out = await smb(`cd "${remote(p)}"; ls`);
    return parseListing(out).map((e) => ({ ...e, path: join(p, e.name) }));
  };
  const stat = async (p) => {
    assertSmbPath(p);
    const e = (await list(dirname(p))).find((x) => x.name === basename(p));
    if (!e) throw new StorageError('NOT_FOUND');
    return e;
  };

  return {
    capabilities: { mkdir: 'native', rename: 'native', serverCopy: false, mtime: true },
    list: async (p) => ({ entries: await list(p), cursor: null }),
    stat,
    async read(p, { signal } = {}) {
      const st = await stat(p);
      if (st.type === 'dir') throw new StorageError('IS_DIR');
      const spool = path.join(work, `get-${randomBytes(6).toString('hex')}`);
      try { await smb(`get "${remote(p)}" "${spool}"`, { signal, timeout: 0 }); } catch (e) { await fs.rm(spool, { force: true }); throw e; }
      const stream = createReadStream(spool);
      stream.once('close', () => { fs.rm(spool, { force: true }).catch(() => {}); });
      return { stream, size: (await fs.stat(spool)).size };
    },
    async write(p, stream, { signal } = {}) {
      const target = remote(p);
      const tmp = remote(join(dirname(p), `.ologicos-tmp-${randomBytes(6).toString('hex')}`));
      const spool = path.join(work, `put-${randomBytes(6).toString('hex')}`);
      try {
        await pipeline(stream, createWriteStream(spool, { mode: 0o600 }), { signal });
        await smb(`put "${spool}" "${tmp}"`, { signal, timeout: 0 });
        const exists = await stat(p).then(() => true, (e) => { if (e.code === 'NOT_FOUND') return false; throw e; });
        const rename = (a, b) => smb(`rename "${a}" "${b}"`);
        if (exists) await replaceViaBackup({ rename, remove: (x) => smb(`del "${x}"`) }, tmp, target);
        else await rename(tmp, target);
      } catch (e) {
        await smb(`del "${tmp}"`).catch(() => {});
        throw signal?.aborted ? new StorageError('ABORTED') : toStorageError(e);
      } finally { await fs.rm(spool, { force: true }); }
    },
    mkdir: async (p) => { await smb(`mkdir "${remote(p)}"`); },
    rename: async (from, to) => { await smb(`rename "${remote(from)}" "${remote(to)}"`); },
    async remove(p) {
      const st = await stat(p);
      await smb(`${st.type === 'dir' ? 'rmdir' : 'del'} "${remote(p)}"`);
    },
    close: async () => { await fs.rm(work, { recursive: true, force: true }); },
  };
}
