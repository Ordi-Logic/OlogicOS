/**
 * Tampon d'écriture pour les collections de métriques haute fréquence : regroupe les insertions
 * et les envoie en un seul `insertMany` (flush toutes les `flushMs` ou dès `maxDocs` documents).
 * - Mémoire bornée : au plus `maxQueued` documents par collection, en file ou en cours d'écriture. Au-delà (base lente ou injoignable),
 *   les nouveaux documents sont abandonnés, avec un avertissement par épisode.
 * - Une erreur de flush est journalisée (code uniquement, jamais le contenu) et les documents du lot sont abandonnés
 *   (un échec persistant ne doit pas faire gonfler la mémoire).
 */
export function createWriteBuffer({ flushMs = 2000, maxDocs = 50, maxQueued = 5000, log = console } = {}) {
  const queues = new Map(); // nom physique → { col, docs: [], held, full, timer, inflight: Promise }
  let stopped = false;

  async function flush(name) {
    const q = queues.get(name);
    if (!q) return;
    clearTimeout(q.timer); q.timer = null;
    const docs = q.docs; q.docs = [];
    // Les flushs d'une même collection sont sérialisés : un flush forcé attend celui en cours.
    q.inflight = q.inflight.then(async () => {
      if (!docs.length) return;
      try { await q.col.insertMany(docs, { ordered: false }); } catch (e) {
        log.warn?.({ collection: name, count: docs.length, err: e.code ?? 'WRITE' }, 'Flush du tampon de métriques en échec');
      } finally { q.held -= docs.length; }
    });
    await q.inflight;
  }

  return {
    /** Met `doc` en file ; retourne immédiatement. */
    add(col, doc) {
      if (stopped) return col.insertOne(doc);
      const name = col.collectionName;
      let q = queues.get(name);
      if (!q) { q = { col, docs: [], held: 0, full: false, timer: null, inflight: Promise.resolve() }; queues.set(name, q); }
      if (q.held >= maxQueued) {
        if (!q.full) { q.full = true; log.warn?.({ collection: name, held: q.held }, 'Tampon de métriques plein : nouveaux documents abandonnés'); }
        return undefined;
      }
      q.full = false;
      q.held++;
      q.docs.push(doc);
      if (q.docs.length >= Math.min(maxDocs, maxQueued)) { flush(name).catch(() => {}); return undefined; }
      if (!q.timer) { q.timer = setTimeout(() => flush(name).catch(() => {}), flushMs); q.timer.unref?.(); }
      return undefined;
    },
    flush,
    async flushAll() { await Promise.all([...queues.keys()].map(flush)); },
    pending: () => [...queues.values()].reduce((n, q) => n + q.docs.length, 0),
    /** Arrêt : flush final ; les ajouts suivants repassent en écriture directe. */
    async stop() { stopped = true; await this.flushAll(); },
  };
}
