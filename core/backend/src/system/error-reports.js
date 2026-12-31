import { createHash, randomUUID } from 'node:crypto';

/**
 * Rapports d'erreurs inattendues (interface, API, processus), consultables par les administrateurs dans « Événements ».
 * Écrits directement dans `system_events`, **sans passer par le bus** : ni notification, ni temps réel, ni écouteur de module.
 * Jamais le message de l'erreur (il peut contenir un secret) : nom, code et cadres de pile sans origine ni requête d'URL.
 */
export const ERROR_TYPES = ['core.error.ui', 'core.error.http', 'core.error.process'];

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,60}$/;
const CODE = /^[A-Za-z0-9_.-]{1,60}$/;
const FRAME = /:\d+:\d+\)?$/;
const MAX_FRAMES = 12;

/** Cadres d'appel seuls, V8 (`at …`) sinon Firefox/Safari (`fn@url:l:c`). */
export function stackFrames(stack) {
  const lines = String(stack ?? '').slice(0, 8000).split('\n');
  const v8 = lines.filter((l) => /^\s*at /.test(l));
  return (v8.length ? v8 : lines.filter((l) => /^[^\s@]*@\S+$/.test(l)))
    .filter((l) => FRAME.test(l))
    .slice(0, MAX_FRAMES)
    .map((l) => l.trim().replace(/[a-z][a-z0-9+.-]*:\/\/(?=[^/\s]*\/)[^/\s()]+/gi, '').replace(/[?#][^:\s()]*(?=:\d)/g, '').slice(0, 200));
}

export function createErrorReporter({ repo, log, now = Date.now, windowMs = 3_600_000, maxPerWindow = 100 }) {
  const seen = new Map(); // empreinte → { since, count, id }

  /** Ne lève et ne rejette jamais : un rejet ici reviendrait par `unhandledRejection`. */
  return async function report({ source, name, code, stack, where = null, moduleId = null }) {
    try {
      const frames = stackFrames(stack);
      const error = NAME.test(name ?? '') ? name : 'Error';
      const errorCode = CODE.test(String(code ?? '')) ? String(code) : null;
      const key = createHash('sha256').update(JSON.stringify([source, error, errorCode, where, moduleId, frames.slice(0, 3)])).digest('hex');
      const t = now();
      for (const [k, v] of seen) if (t - v.since >= windowMs) seen.delete(k);
      const known = seen.get(key);
      if (known) {
        known.count += 1;
        await repo.count(known.id, known.count);
        return;
      }
      if (seen.size >= maxPerWindow) return; // rafale d'erreurs toutes différentes : on cesse d'écrire jusqu'à la fenêtre suivante
      const id = randomUUID();
      seen.set(key, { since: t, count: 1, id }); // avant l'écriture : deux erreurs simultanées ne créent qu'une entrée
      await repo.insert({
        id, ts: new Date(t), type: `core.error.${source}`, severity: source === 'ui' ? 'warning' : 'error', moduleId, instanceId: null,
        payload: { name: error, code: errorCode, where, stack: frames, count: 1 },
      });
    } catch (e) {
      log?.warn?.(`Rapport d'erreur non enregistré (${e?.code ?? e?.name ?? 'erreur'})`);
    }
  };
}
