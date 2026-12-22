// Gestionnaire de sessions PTY : un flux brut ssh2 (ctx.connectors.ssh.pty) ↔ le navigateur de l'utilisateur
// (salle Socket.io privée `user:<id>` via ctx.realtime.emitToUser). Les secrets ne quittent jamais ce processus.
import { randomUUID } from 'node:crypto';
import { createTranscript } from './transcript.js';
import { resolveTarget, sshTarget, listTargets } from './targets.js';
import { BastionError, normAdhoc, dims, ROLES, parseTargetId } from './validate.js';
import { auditStart, auditEnd, pushRecent } from './store.js';

const FLUSH_MS = 16;
const FLUSH_BYTES = 4096;
const MAX_INPUT = 64 * 1024;

let current = null;
export const getManager = () => current;

export function createSessionManager(ctx, {
  maxPerUser = Number(process.env.SSH_BASTION_MAX_SESSIONS_PER_USER) || 5,
  maxTotal = Number(process.env.SSH_BASTION_MAX_SESSIONS) || 50,
  idleMs = Number(process.env.SSH_BASTION_IDLE_MS) || 30 * 60_000,
  sweepMs = 30_000,
  adhocRecordTranscript = true,
} = {}) {
  const sessions = new Map();
  const log = ctx.logger ?? { warn() {}, info() {} };
  const emit = (type, payload, opts) => { try { ctx.events.emit(type, payload, opts); } catch { /* jamais bloquant */ } };
  const toUser = (userId, type, payload) => { try { ctx.realtime.emitToUser(userId, type, payload); } catch { /* socket absent */ } };

  const publicOf = (s) => ({
    sessionId: s.id, userId: s.userId, username: s.username, targetId: s.targetId, targetName: s.targetName, targetHost: s.targetHost,
    sourceModule: s.sourceModule, osType: s.osType, startedAt: s.startedAt, lastActivityAt: new Date(s.lastActivity).toISOString(),
  });

  /** Auto-saisie optionnelle (désactivée par défaut) : AireOS `User:`/`Password:`, IOS `enable`. Rien n'est journalisé. */
  function autoLogin(s, text) {
    const a = s.auto;
    if (!a || a.done) { return; }
    a.buf = (a.buf + text).slice(-200);
    const tail = a.buf;
    if (s.osType === 'cisco-aireos') {
      if (a.step === 0 && /User:\s*$/i.test(tail)) { s.pty.write(`${s.creds.username}\r`); a.step = 1; a.buf = ''; }
      else if (a.step === 1 && /Password:\s*$/i.test(tail)) { s.pty.write(`${s.creds.password ?? ''}\r`); a.done = true; s.creds = null; }
    } else if (s.osType === 'cisco-ios' && s.creds.secondaryPassword) {
      if (a.step === 0 && />\s*$/.test(tail)) { s.pty.write('enable\r'); a.step = 1; a.buf = ''; }
      else if (a.step === 1 && /Password:\s*$/i.test(tail)) { s.pty.write(`${s.creds.secondaryPassword}\r`); a.done = true; s.creds = null; }
    }
  }

  async function finish(s, reason) {
    if (s.ended) return;
    s.ended = true;
    clearTimeout(s.flushTimer);
    flush(s);
    sessions.delete(s.id);
    try { s.pty?.close(); } catch { /* déjà fermé */ }
    const endedAt = new Date();
    const durationSec = Math.round((endedAt - new Date(s.startedAt)) / 1000);
    toUser(s.userId, 'ssh-bastion.pty-closed', { sessionId: s.id, reason });
    emit('ssh-bastion.session-closed', { sessionId: s.id, targetName: s.targetName, durationSec, reason });
    await auditEnd(ctx, s.id, { endedAt, durationSec, closeReason: reason, ...(s.transcript ? { transcript: s.transcript.text(), truncated: s.transcript.truncated } : {}) });
  }

  function flush(s) {
    clearTimeout(s.flushTimer); s.flushTimer = null;
    if (!s.out.length) return;
    const data = Buffer.concat(s.out).toString('base64');
    s.out = []; s.outBytes = 0;
    toUser(s.userId, 'ssh-bastion.pty-data', { sessionId: s.id, data });
  }

  async function open({ user, socketId }, msg = {}) {
    if (!ROLES.includes(user?.role)) { emit('ssh-bastion.session-denied', { reason: 'forbidden' }, { severity: 'warning' }); throw new BastionError('forbidden'); }
    const mine = [...sessions.values()].filter((s) => s.userId === user.id).length;
    if (mine >= maxPerUser || sessions.size >= maxTotal) { emit('ssh-bastion.session-denied', { reason: 'too_many_sessions' }, { severity: 'warning' }); throw new BastionError('too_many_sessions'); }

    let target; let record = adhocRecordTranscript; let targetId;
    if (msg.adhoc) {
      target = normAdhoc(msg.adhoc); targetId = `adhoc:${target.host}`;
    } else {
      target = await resolveTarget(ctx, msg.targetId); targetId = msg.targetId;
      if (target.sourceModule === ctx.moduleId) record = target.config?.recordSessionTranscript !== false;
    }
    const { cols, rows } = dims(msg.cols, msg.rows);
    const s = {
      id: randomUUID(), userId: user.id, username: user.email ?? user.username ?? null, socketId, targetId, targetName: target.name, targetHost: `${target.host}:${target.port}`,
      sourceModule: target.sourceModule, osType: target.osType, startedAt: new Date().toISOString(), lastActivity: Date.now(),
      out: [], outBytes: 0, flushTimer: null, ended: false, pty: null,
      transcript: record ? createTranscript() : null,
      creds: msg.autoLogin === true ? { username: target.username, password: target.password, secondaryPassword: target.secondaryPassword } : null,
      auto: msg.autoLogin === true ? { step: 0, done: false, buf: '' } : null,
    };
    sessions.set(s.id, s); // réservé avant l'await : la limite par utilisateur reste fiable en cas d'ouvertures simultanées
    try {
      s.pty = await ctx.connectors.ssh.pty(sshTarget(target), {
        cols, rows, term: 'xterm-256color',
        onData: (buf) => {
          s.lastActivity = Date.now();
          s.transcript?.write(buf);
          if (s.auto && !s.auto.done) autoLogin(s, buf.toString('utf8'));
          s.out.push(buf); s.outBytes += buf.length;
          if (s.outBytes >= FLUSH_BYTES) flush(s); else s.flushTimer ??= setTimeout(() => flush(s), FLUSH_MS);
        },
        onClose: (reason) => { finish(s, reason === 'closed-local' ? 'closed' : 'remote-closed'); },
      });
    } catch (e) {
      sessions.delete(s.id);
      emit('ssh-bastion.session-denied', { reason: e.code ?? 'error', targetName: target.name }, { severity: 'warning' });
      throw new BastionError(e.code ?? 'connect_failed');
    }
    s.creds = s.auto ? s.creds : null;
    await auditStart(ctx, {
      sessionId: s.id, userId: s.userId, username: s.username, targetName: s.targetName, targetHost: s.targetHost, sourceModule: s.sourceModule,
      startedAt: new Date(s.startedAt), endedAt: null, durationSec: null, recorded: !!s.transcript,
    });
    if (!msg.adhoc) pushRecent(ctx, user.id, targetId).catch(() => {});
    emit('ssh-bastion.session-opened', { sessionId: s.id, targetName: s.targetName, targetHost: s.targetHost, sourceModule: s.sourceModule, userId: s.userId });
    return { sessionId: s.id, targetName: s.targetName, osType: s.osType, targetId };
  }

  const own = (user, sessionId) => {
    const s = sessions.get(String(sessionId));
    if (!s || s.userId !== user.id) throw new BastionError('session_not_found'); // propriété vérifiée : jamais de pilotage d'une session tierce
    return s;
  };

  return {
    open,
    input({ user }, { sessionId, data }) {
      const s = own(user, sessionId);
      if (typeof data !== 'string' || data.length > MAX_INPUT) throw new BastionError('invalid_input');
      s.lastActivity = Date.now();
      s.pty.write(data);
      return {};
    },
    resize({ user }, { sessionId, cols, rows }) {
      const s = own(user, sessionId);
      const d = dims(cols, rows);
      s.pty.resize(d.cols, d.rows);
      return {};
    },
    async close({ user }, { sessionId }) { const s = own(user, sessionId); await finish(s, 'closed'); return {}; },
    /** Fermeture forcée par un admin (ou par le propriétaire via l'API). */
    async closeById(sessionId, reason = 'closed-by-admin') { const s = sessions.get(sessionId); if (s) await finish(s, reason); return !!s; },
    async closeSocket(socketId) { for (const s of [...sessions.values()]) if (s.socketId === socketId) await finish(s, 'client-disconnected'); },
    list: ({ userId } = {}) => [...sessions.values()].filter((s) => !userId || s.userId === userId).map(publicOf),
    get size() { return sessions.size; },
    sweepIdle(now = Date.now()) { for (const s of [...sessions.values()]) if (now - s.lastActivity > idleMs) finish(s, 'idle-timeout'); },
    startSweeper() { const t = setInterval(() => this.sweepIdle(), sweepMs); t.unref?.(); return () => clearInterval(t); },
    async closeAll() { for (const s of [...sessions.values()]) await finish(s, 'shutdown'); },
    _sessions: sessions, _log: log,
  };
}

export function initManager(ctx, opts) {
  current = createSessionManager(ctx, opts);
  current.stopSweeper = current.startSweeper();
  return current;
}
export { parseTargetId, listTargets };
