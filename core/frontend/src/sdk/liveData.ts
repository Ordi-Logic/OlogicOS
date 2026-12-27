import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../auth/session';
import { useIsActive } from './activity';
import { useConnection } from './socket';

export interface LiveDataOptions {
  /** Identité de la donnée (en général l'URL) : un changement repart de zéro. */
  key: string;
  /** Intervalle après la fin du chargement précédent ; 0 = un seul chargement. */
  everyMs?: number;
  timeoutMs?: number;
}

export interface LiveData<T> {
  data: T | undefined;
  error: unknown;
  reload: () => Promise<void>;
  /** Recharge maintenant si la donnée est visible, sinon dès qu'elle le redevient. */
  invalidate: () => void;
  /** Remplace la donnée ; une réponse déjà en route, plus ancienne, est ignorée. */
  mutate: (next: (current: T | undefined) => T) => void;
  /** Heure (ms) du dernier chargement réussi. */
  updatedAt: number | null;
  /** Les données affichées n'ont pas pu être actualisées. */
  stale: boolean;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BACKOFF_MS = 60_000;

interface Snapshot<T> { key: string | null; data: T | undefined; error: unknown; updatedAt: number | null }
type Fetcher<T> = (signal: AbortSignal) => Promise<T>;

function createRunner<T>(opts: {
  fetch: () => Fetcher<T> | null;
  everyMs: () => number;
  timeoutMs: () => number;
  onData: (data: T) => void;
  onError: (error: unknown) => void;
}) {
  let active = false;
  let started = false;
  let disposed = false;
  let outdated = false;
  let generation = 0;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | null = null;
  let inFlight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;

  const schedule = () => {
    clearTimeout(timer);
    const every = opts.everyMs();
    if (disposed || !active || !every) return;
    // Cible en échec : on espace les essais, sans jamais aller plus vite que le rythme normal.
    const delay = failures > 1 ? Math.min(every * 2 ** (failures - 1), Math.max(every, MAX_BACKOFF_MS)) : every;
    timer = setTimeout(() => void run(), delay);
  };

  const execute = async () => {
    const fetcher = opts.fetch();
    if (!fetcher) return;
    const ctrl = new AbortController();
    controller = ctrl;
    const startedAt = generation;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => { ctrl.abort(); reject(new ApiError(0, 'TIMEOUT')); }, opts.timeoutMs());
    });
    try {
      const data = await Promise.race([fetcher(ctrl.signal), expired]);
      if (disposed || startedAt !== generation) return;
      failures = 0;
      opts.onData(data);
    } catch (error) {
      if (disposed || startedAt !== generation) return;
      failures += 1;
      opts.onError(error);
    } finally {
      clearTimeout(deadline);
    }
  };

  /**
   * Un seul chargement à la fois. Une demande faite pendant un chargement en relance un après lui :
   * la réponse en cours peut dater d'avant la modification qui a motivé la demande.
   */
  function run(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (inFlight) {
      queued ??= inFlight.then(() => { queued = null; return run(); });
      return queued;
    }
    clearTimeout(timer);
    started = true;
    outdated = false;
    inFlight = execute().finally(() => { inFlight = null; if (!queued) schedule(); });
    return inFlight;
  }

  return {
    run,
    setActive(next: boolean) {
      if (next === active) return;
      active = next;
      if (!next) clearTimeout(timer);
      else if (!started || outdated || opts.everyMs()) void run();
    },
    /** La donnée vient d'être remplacée localement : la réponse en route est périmée. */
    supersede() {
      generation += 1;
    },
    /** Le lien avec le serveur a été rétabli : ce qui est affiché a pu changer entre-temps. */
    refreshWhenPossible() {
      if (active) void run();
      else outdated = true;
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
    },
  };
}

/**
 * Donnée serveur tenue à jour : en pause quand on ne la voit pas, jamais deux requêtes à la fois,
 * délai maximal, essais espacés en cas d'échec et rechargement après une reconnexion.
 * `fetcher` à `null` = inactif. Transmettre `signal` à `apiFetch`.
 */
export function useLiveData<T>(fetcher: Fetcher<T> | null, { key, everyMs = 0, timeoutMs = DEFAULT_TIMEOUT_MS }: LiveDataOptions): LiveData<T> {
  const id = fetcher ? key : null;
  const active = useIsActive();
  const epoch = useConnection((s) => s.epoch);
  const [snap, setSnap] = useState<Snapshot<T>>({ key: null, data: undefined, error: null, updatedAt: null });
  const latest = useRef({ fetcher, everyMs, timeoutMs, active });
  latest.current = { fetcher, everyMs, timeoutMs, active };
  const runner = useRef<ReturnType<typeof createRunner<T>> | null>(null);
  const seenEpoch = useRef(epoch);

  useEffect(() => {
    if (id === null) return undefined;
    const current = createRunner<T>({
      fetch: () => latest.current.fetcher,
      everyMs: () => latest.current.everyMs,
      timeoutMs: () => latest.current.timeoutMs,
      onData: (data) => setSnap({ key: id, data, error: null, updatedAt: Date.now() }),
      onError: (error) => setSnap((s) => (s.key === id ? { ...s, error } : { key: id, data: undefined, error, updatedAt: null })),
    });
    runner.current = current;
    current.setActive(latest.current.active);
    return () => { current.dispose(); runner.current = null; setSnap({ key: null, data: undefined, error: null, updatedAt: null }); };
  }, [id, everyMs]);

  useEffect(() => { runner.current?.setActive(active); }, [active]);

  useEffect(() => {
    if (epoch === seenEpoch.current) return;
    seenEpoch.current = epoch;
    runner.current?.refreshWhenPossible();
  }, [epoch]);

  const reload = useCallback(() => runner.current?.run() ?? Promise.resolve(), []);
  const invalidate = useCallback(() => runner.current?.refreshWhenPossible(), []);
  const mutate = useCallback((next: (current: T | undefined) => T) => {
    if (id === null) return;
    runner.current?.supersede();
    setSnap((s) => ({ key: id, data: next(s.key === id ? s.data : undefined), error: null, updatedAt: Date.now() }));
  }, [id]);
  const mine = id !== null && snap.key === id;
  return {
    data: mine ? snap.data : undefined,
    error: mine ? snap.error : null,
    updatedAt: mine ? snap.updatedAt : null,
    stale: mine && snap.error !== null && snap.data !== undefined,
    reload,
    invalidate,
    mutate,
  };
}

/**
 * `setInterval` qui s'arrête hors écran, relance `fn` dès le retour et saute un tour tant que la promesse
 * précédente n'est pas réglée. `ms` à `null` = inactif. Pour une simple lecture, préférer `useLiveData`.
 */
export function useLiveInterval(fn: () => unknown, ms: number | null): void {
  const active = useIsActive();
  const latest = useRef(fn);
  latest.current = fn;
  const paused = useRef(false);
  useEffect(() => {
    if (ms === null) { paused.current = false; return undefined; }
    if (!active) { paused.current = true; return undefined; }
    let pending = false;
    const run = () => {
      if (pending) return;
      const result = latest.current();
      if (result instanceof Promise) { pending = true; void result.catch(() => {}).finally(() => { pending = false; }); }
    };
    if (paused.current) { paused.current = false; run(); }
    const timer = setInterval(run, ms);
    return () => clearInterval(timer);
  }, [active, ms]);
}
