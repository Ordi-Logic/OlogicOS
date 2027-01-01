import { WebSocket } from 'ws';
import { ConnectorError, redact } from './errors.js';

/**
 * Connecteur WebSocket client (une session = une connexion persistante initiée par le module).
 * TLS auto-signé / CA privée / certificat client par appel (`insecure`, `ca`, `cert` + `key`), ping natif périodique avec détection de pair muet,
 * taille de message bornée, aucune URL ni secret dans les messages d'erreur.
 */
export function createWebsocketConnector({ defaultConnectTimeoutMs = 10_000, defaultMaxPayload = 8 * 1024 * 1024 } = {}) {
  const sessions = new Set();
  const pending = new Set(); // connexions en cours : close() doit pouvoir les abandonner

  function mapError(e) {
    if (e instanceof ConnectorError) return e;
    const code = e?.code ?? e?.cause?.code ?? '';
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|DEPTH_ZERO/.test(code)) return new ConnectorError('TLS', `certificat refusé (${code})`, { cause: e });
    if (/401|403/.test(String(e?.message))) return new ConnectorError('AUTH', 'accès refusé par le serveur', { cause: e });
    if (/Max payload/i.test(String(e?.message)) || code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') return new ConnectorError('TOO_LARGE', 'message trop volumineux', { cause: e });
    return new ConnectorError('CONNECT', redact(`connexion impossible (${code || 'erreur réseau'})`), { cause: e });
  }

  function parseUrl(url) {
    let u;
    try { u = new URL(url); } catch { throw new ConnectorError('INVALID_TARGET', 'URL invalide'); }
    if (!['ws:', 'wss:'].includes(u.protocol)) throw new ConnectorError('INVALID_TARGET', 'protocole ws(s) requis');
    if (u.username || u.password) throw new ConnectorError('INVALID_TARGET', 'identifiants dans l\'URL interdits');
    return u;
  }

  /**
   * connect({ url, insecure, ca, cert, key, protocols, raw, headers, connectTimeoutMs, pingIntervalMs, pongTimeoutMs, maxPayload, signal })
   * → { send(obj), onMessage(fn), onClose(fn), close(), get state }
   * Messages reçus : JSON parsé (message non JSON → ignoré) ; avec `raw: true`, `Buffer` tel quel (protocoles binaires),
   * et `send` accepte un `Buffer`. `protocols` : sous-protocoles proposés (le serveur doit en retenir un). `onClose(fn)` reçoit `{ code }`.
   */
  async function connect(opts = {}) {
    const u = parseUrl(opts.url);
    const connectTimeoutMs = opts.connectTimeoutMs ?? defaultConnectTimeoutMs;
    const ws = new WebSocket(u.href, opts.protocols ?? [], {
      headers: opts.headers ?? {},
      rejectUnauthorized: !opts.insecure,
      ...(opts.ca ? { ca: opts.ca } : {}),
      ...(opts.cert && opts.key ? { cert: opts.cert, key: opts.key } : {}),
      handshakeTimeout: connectTimeoutMs,
      maxPayload: opts.maxPayload ?? defaultMaxPayload,
      followRedirects: false,
      perMessageDeflate: false,
    });
    const messageHandlers = new Set();
    const closeHandlers = new Set();
    const backlog = [];
    let closed = false;
    let lastPong = Date.now();
    let pingTimer = null;

    const finish = (info) => {
      if (closed) return;
      closed = true;
      clearInterval(pingTimer);
      sessions.delete(session);
      for (const fn of closeHandlers) { try { fn(info); } catch { /* écouteur défaillant */ } }
    };

    const session = {
      get state() { return closed ? 'closed' : ws.readyState === WebSocket.OPEN ? 'open' : 'connecting'; },
      send(obj) {
        if (closed || ws.readyState !== WebSocket.OPEN) throw new ConnectorError('CLOSED', 'session fermée');
        ws.send(typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj));
      },
      onMessage(fn) {
        messageHandlers.add(fn);
        // Messages arrivés avant le premier écouteur (ex. `auth_required` envoyé dès l'ouverture) : livrés, pas perdus.
        const queued = backlog.splice(0);
        for (const m of queued) { try { fn(m); } catch { /* écouteur défaillant */ } }
        return () => messageHandlers.delete(fn);
      },
      onClose(fn) { closeHandlers.add(fn); return () => closeHandlers.delete(fn); },
      close() {
        if (closed) return;
        try { ws.close(1000); } catch { /* déjà fermé */ }
        setTimeout(() => { try { ws.terminate(); } catch { /* idem */ } }, 500).unref?.();
        finish({ code: 'CLOSED' });
      },
    };

    // Écouteurs posés AVANT l'ouverture : le serveur peut envoyer un message dans le même paquet que l'upgrade.
    ws.on('message', (data) => {
      let msg;
      if (opts.raw) msg = Buffer.isBuffer(data) ? data : Buffer.from(data);
      else { try { msg = JSON.parse(data.toString('utf8')); } catch { return; } }
      if (!messageHandlers.size) { if (backlog.length < 100) backlog.push(msg); return; }
      for (const fn of messageHandlers) { try { fn(msg); } catch { /* écouteur défaillant */ } }
    });
    ws.on('pong', () => { lastPong = Date.now(); });

    let abandon;
    await new Promise((resolve, reject) => {
      abandon = () => { try { ws.terminate(); } catch { /* idem */ } reject(new ConnectorError('CLOSED', 'connecteur fermé')); };
      pending.add(abandon);
      const onAbort = () => { try { ws.terminate(); } catch { /* idem */ } reject(new ConnectorError('TIMEOUT', 'connexion annulée')); };
      if (opts.signal?.aborted) return onAbort();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      ws.once('open', () => { opts.signal?.removeEventListener('abort', onAbort); resolve(); });
      ws.once('error', (e) => {
        opts.signal?.removeEventListener('abort', onAbort);
        reject(/timed out|timeout/i.test(String(e?.message)) ? new ConnectorError('TIMEOUT', `délai dépassé (${connectTimeoutMs} ms)`, { cause: e }) : mapError(e));
      });
    }).finally(() => pending.delete(abandon));

    sessions.add(session);
    ws.on('error', (e) => finish({ code: mapError(e).code }));
    ws.on('close', () => finish({ code: 'CLOSED' }));

    const pingIntervalMs = opts.pingIntervalMs ?? 0;
    if (pingIntervalMs > 0) {
      const pongTimeoutMs = opts.pongTimeoutMs ?? pingIntervalMs * 2;
      pingTimer = setInterval(() => {
        if (Date.now() - lastPong > pongTimeoutMs) { ws.terminate(); finish({ code: 'TIMEOUT' }); return; }
        try { ws.ping(); } catch { /* fermé entre-temps */ }
      }, pingIntervalMs);
      pingTimer.unref?.();
    }
    return session;
  }

  return {
    connect,
    stats: () => ({ sessions: sessions.size }),
    async close() { for (const abandon of [...pending]) abandon(); for (const s of [...sessions]) s.close(); },
  };
}
