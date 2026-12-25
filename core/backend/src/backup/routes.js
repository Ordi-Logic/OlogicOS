// Sauvegarde complète : état, exécution immédiate, téléchargement. Administrateur uniquement ; les réglages passent par /api/system/settings.
import { BackupError, MIN_PASSPHRASE } from './cipher.js';

export async function backupRoutes(app, { backup }) {
  const admin = { preHandler: app.requireRole('admin') };
  const limited = { ...admin, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } };
  const fail = (reply, e) => {
    if (!(e instanceof BackupError)) throw e;
    return reply.code(e.statusCode).send({ error: e.code });
  };

  app.get('/api/system/backup', admin, async () => backup.status());

  app.post('/api/system/backup/run', limited, async (req, reply) => {
    try {
      const r = await backup.run();
      app.audit?.(req, 'backup.run', { meta: { file: r.file } });
      return r;
    } catch (e) {
      app.audit?.(req, 'backup.run', { outcome: 'failure', meta: { reason: e.code } });
      return fail(reply, e);
    }
  });

  app.post('/api/system/backup/download', {
    ...limited,
    schema: { body: { type: 'object', required: ['passphrase'], additionalProperties: false, properties: { passphrase: { type: 'string', minLength: MIN_PASSPHRASE, maxLength: 256 } } } },
  }, async (req, reply) => {
    try {
      const { name, stream, size } = await backup.download(req.body.passphrase);
      app.audit?.(req, 'backup.download', { meta: { file: name } });
      return reply.header('content-type', 'application/octet-stream').header('content-length', size)
        .header('content-disposition', `attachment; filename="${name}"`).send(stream);
    } catch (e) { return fail(reply, e); }
  });
}
