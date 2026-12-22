/** Constantes et aides de codage SMB2/3 (MS-SMB2). Tout est petit-boutiste ; les chaînes sont en UTF-16LE. */
export const CMD = { NEGOTIATE: 0, SESSION_SETUP: 1, LOGOFF: 2, TREE_CONNECT: 3, TREE_DISCONNECT: 4, CREATE: 5, CLOSE: 6, FLUSH: 7, READ: 8, WRITE: 9, LOCK: 10, IOCTL: 11, CANCEL: 12, ECHO: 13, QUERY_DIRECTORY: 14, CHANGE_NOTIFY: 15, QUERY_INFO: 16, SET_INFO: 17 };

export const ST = {
  OK: 0, MORE_PROCESSING: 0xc0000016, NO_MORE_FILES: 0x80000006, BUFFER_OVERFLOW: 0x80000005, PIPE_EMPTY: 0xc00000d9,
  UNSUCCESSFUL: 0xc0000001, NOT_SUPPORTED: 0xc00000bb, INVALID_PARAMETER: 0xc000000d, INVALID_INFO_CLASS: 0xc0000003, INFO_LENGTH_MISMATCH: 0xc0000004,
  NO_SUCH_FILE: 0xc000000f, ACCESS_DENIED: 0xc0000022, OBJECT_NAME_INVALID: 0xc0000033, OBJECT_NAME_NOT_FOUND: 0xc0000034, OBJECT_NAME_COLLISION: 0xc0000035,
  OBJECT_PATH_NOT_FOUND: 0xc000003a, LOGON_FAILURE: 0xc000006d, DISK_FULL: 0xc000007f, MEDIA_WRITE_PROTECTED: 0xc00000a2, BAD_NETWORK_NAME: 0xc00000cc,
  NOT_SAME_DEVICE: 0xc00000d4, FILE_IS_A_DIRECTORY: 0xc00000ba, DIRECTORY_NOT_EMPTY: 0xc0000101, NOT_A_DIRECTORY: 0xc0000103, FILE_CLOSED: 0xc0000128,
  USER_SESSION_DELETED: 0xc0000203, INSUFFICIENT_RESOURCES: 0xc000009a, END_OF_FILE: 0xc0000011, INVALID_DEVICE_REQUEST: 0xc0000010,
  FS_DRIVER_REQUIRED: 0xc000019c, REQUEST_NOT_ACCEPTED: 0xc00000d0, TOO_MANY_OPENED_FILES: 0xc000011f, FILE_TOO_LARGE: 0xc0000904, INVALID_SMB: 0x00010002,
  NETWORK_NAME_DELETED: 0xc00000c9, CONNECTION_DISCONNECTED: 0xc000020c, TOO_MANY_SESSIONS: 0xc00000ce, IO_TIMEOUT: 0xc00000b5,
};

export const FLAG = { RESPONSE: 0x1, ASYNC: 0x2, RELATED: 0x4, SIGNED: 0x8 };
export const DIALECT = { SMB202: 0x0202, SMB210: 0x0210, SMB300: 0x0300, SMB302: 0x0302, WILDCARD: 0x02ff };

export const ATTR = { READONLY: 0x1, DIRECTORY: 0x10, NORMAL: 0x80 };

/** Code d'erreur générique de stockage → statut NT. */
export function statusOfStorage(code) {
  switch (code) {
    case 'NOT_FOUND': return ST.OBJECT_NAME_NOT_FOUND;
    case 'EXISTS': return ST.OBJECT_NAME_COLLISION;
    case 'NOT_EMPTY': return ST.DIRECTORY_NOT_EMPTY;
    case 'NOT_DIR': return ST.NOT_A_DIRECTORY;
    case 'IS_DIR': return ST.FILE_IS_A_DIRECTORY;
    case 'READ_ONLY': return ST.MEDIA_WRITE_PROTECTED;
    case 'FORBIDDEN': case 'AUTH': return ST.ACCESS_DENIED;
    case 'QUOTA': return ST.DISK_FULL;
    case 'TOO_LARGE': return ST.FILE_TOO_LARGE;
    case 'INVALID_INPUT': return ST.OBJECT_NAME_INVALID;
    case 'UNSUPPORTED': return ST.NOT_SUPPORTED;
    case 'TIMEOUT': return ST.IO_TIMEOUT;
    case 'ABORTED': return ST.UNSUCCESSFUL;
    default: return ST.UNSUCCESSFUL;
  }
}

const EPOCH_DELTA = 11644473600000n;
/** Date → FILETIME (intervalles de 100 ns depuis 1601). `null` → 0. */
export function filetime(d) {
  const ms = d instanceof Date ? d.getTime() : Number(d);
  if (!Number.isFinite(ms) || ms <= 0) return 0n;
  return (BigInt(Math.trunc(ms)) + EPOCH_DELTA) * 10000n;
}

export const align8 = (n) => (n + 7) & ~7;

/** Lecture bornée : lève si le message est tronqué plutôt que de lire hors tampon. */
export function slice(buf, off, len) {
  if (!Number.isInteger(off) || !Number.isInteger(len) || off < 0 || len < 0 || off + len > buf.length) throw Object.assign(new Error('SMB_TRUNCATED'), { code: 'SMB_TRUNCATED' });
  return buf.subarray(off, off + len);
}
