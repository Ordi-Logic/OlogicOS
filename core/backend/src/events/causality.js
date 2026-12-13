import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

/** Exécute fn dans un contexte de causalité { runId, depth } : tout événement émis sur le bus en hérite. */
export const runWithOrigin = (origin, fn) => store.run(Object.freeze({ runId: String(origin.runId), depth: Number(origin.depth) || 0 }), fn);
export const currentOrigin = () => store.getStore() ?? null;
