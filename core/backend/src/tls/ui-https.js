// HTTPS de l'interface OlogicOS : second port TLS qui remet requêtes et `upgrade` (Socket.io) au serveur HTTP principal.
// Le certificat vient du coffre-fort et est rechargé à chaud. Le port HTTP reste ouvert : c'est l'accès de secours.
import https from 'node:https';
import { X509Certificate } from 'node:crypto';

export function createUiHttps({ app, vault, settings, port, host = '0.0.0.0', log = console }) {
  let server = null;
  let state = { listening: false, notAfter: null, error: null };
  let chain = Promise.resolve();
  const serial = (fn) => { const run = chain.then(fn); chain = run.catch(() => {}); return run; };
  const selected = () => settings.get().https?.certificateId || null;

  async function stop() {
    if (!server) return;
    const s = server; server = null;
    await new Promise((resolve) => { s.close(() => resolve()); s.closeAllConnections?.(); });
  }

  /** Options TLS du certificat choisi ; lève `CERT_INVALID` sans détail. */
  async function load(id) {
    const c = await vault.openCertificate(id);
    try {
      return { options: { cert: c.certificatePem, key: c.privateKeyPem, passphrase: c.passphrase || undefined, minVersion: 'TLSv1.2' }, notAfter: new Date(new X509Certificate(c.certificatePem).validTo).toISOString() };
    } catch { throw Object.assign(new Error('CERT_INVALID'), { code: 'CERT_INVALID' }); }
  }

  async function reconcile() {
    const id = selected();
    if (!id) { await stop(); state = { listening: false, notAfter: null, error: null }; return; }
    try {
      const { options, notAfter } = await load(id);
      if (server) { try { server.setSecureContext(options); } catch { throw Object.assign(new Error('CERT_INVALID'), { code: 'CERT_INVALID' }); } }
      else {
        let next;
        try { next = https.createServer(options, (req, res) => app.server.emit('request', req, res)); } catch { throw Object.assign(new Error('CERT_INVALID'), { code: 'CERT_INVALID' }); }
        next.on('upgrade', (req, socket, head) => app.server.emit('upgrade', req, socket, head));
        next.on('tlsClientError', () => {});
        next.requestTimeout = app.server.requestTimeout;
        next.headersTimeout = app.server.headersTimeout;
        await new Promise((resolve, reject) => { next.once('error', reject); next.listen(port, host, () => { next.off('error', reject); resolve(); }); });
        next.on('error', (e) => log.warn?.({ code: e.code }, 'HTTPS de l\'interface : erreur serveur'));
        server = next;
      }
      state = { listening: true, notAfter, error: null };
    } catch (e) {
      const error = e.code === 'EADDRINUSE' ? 'PORT_IN_USE' : e.code === 'EACCES' ? 'PORT_DENIED' : e.code ?? 'CERT_INVALID';
      // Certificat remplacé par un contenu inutilisable : l'ancien contexte reste servi.
      state = { ...state, listening: !!server, error };
      if (error === 'CREDENTIAL_NOT_FOUND') { await stop(); state = { listening: false, notAfter: null, error }; }
      log.warn?.({ code: error }, 'HTTPS de l\'interface : certificat ou port inutilisable');
    }
  }

  return {
    apply: () => serial(reconcile),
    /** Entrée du coffre créée, modifiée ou supprimée. */
    changed: (entry) => (entry && entry.id === selected() ? serial(reconcile) : Promise.resolve()),
    status: () => ({ certificateId: selected(), port: server?.address()?.port ?? port, ...state }),
    stop: () => serial(async () => { await stop(); state = { listening: false, notAfter: null, error: null }; }),
  };
}

export async function uiHttpsRoutes(app, { uiHttps, settings, vault }) {
  const admin = { preHandler: app.requireRole('admin') };
  app.get('/api/system/https', admin, async () => uiHttps.status());
  app.put('/api/system/https', { ...admin, schema: { body: { type: 'object', required: ['certificateId'], additionalProperties: false, properties: { certificateId: { type: ['string', 'null'], maxLength: 64 } } } } }, async (req, reply) => {
    const { certificateId } = req.body;
    if (certificateId) {
      // Vérifié avant d'enregistrer : l'entrée doit exister et être un certificat.
      try { await vault.openCertificate(certificateId); } catch (e) { return reply.code(e.statusCode ?? 400).send({ error: e.code ?? 'CERT_INVALID', message: e.code ?? 'CERT_INVALID' }); }
    }
    await settings.patch({ https: { certificateId: certificateId ?? '' } });
    app.audit?.(req, 'settings.update', { meta: { section: 'https' } });
    await uiHttps.apply();
    return uiHttps.status();
  });
}
