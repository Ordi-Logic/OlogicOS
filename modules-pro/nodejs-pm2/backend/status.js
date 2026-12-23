// Dernier état par instance, historique CPU/RAM borné et transitions → événements (une fois par changement).
const states = new Map();
const HISTORY = 120;
const WINDOW_MS = 5 * 60_000;
const LOOP_RESTARTS = 3;

export function stateOf(id) {
  let s = states.get(id);
  if (!s) { s = { snapshot: null, lastAt: 0, failures: 0, history: [], apps: new Map() }; states.set(id, s); }
  return s;
}
export const forget = (id) => states.delete(id);

/** Résume les processus d'une application : errored > stopped > online. */
const statusOf = (procs) => (procs.some((p) => p.status === 'errored') ? 'errored' : procs.some((p) => p.status === 'online') ? 'online' : 'stopped');

/** → { status, events: [{ type, severity, payload }] } ; `overview` null = hôte injoignable. */
export function track(state, overview, now = Date.now()) {
  const events = [];
  if (!overview || overview.error) {
    state.failures += 1;
    if (state.failures === 2) events.push({ type: 'host-offline', severity: 'critical', payload: {} });
    return { status: 'down', events };
  }
  if (state.failures >= 2) events.push({ type: 'host-recovered', severity: 'info', payload: {} });
  state.failures = 0;
  let degraded = false;
  for (const { name } of overview.apps) {
    const procs = overview.processes.filter((p) => p.name === name);
    if (!procs.length) { state.apps.delete(name); continue; } // non démarrée ou arrêtée puis retirée de PM2
    const status = statusOf(procs);
    const restarts = procs.reduce((n, p) => n + p.restarts, 0);
    const prev = state.apps.get(name) ?? { status, restarts, marks: [], down: false, loop: false };
    const marks = prev.marks.filter((t) => now - t < WINDOW_MS);
    for (let i = 0; i < Math.min(restarts - prev.restarts, 10); i += 1) marks.push(now);
    const down = status === 'errored';
    const loop = marks.length >= LOOP_RESTARTS;
    if (down && !prev.down) events.push({ type: 'app-down', severity: 'critical', payload: { app: name } });
    if (!down && prev.down && status === 'online') events.push({ type: 'app-recovered', severity: 'info', payload: { app: name } });
    if (loop && !prev.loop) events.push({ type: 'app-restart-loop', severity: 'warning', payload: { app: name, restarts: marks.length } });
    state.apps.set(name, { status, restarts, marks, down, loop });
    degraded ||= down || loop;
  }
  const sum = (k) => overview.processes.reduce((n, p) => n + p[k], 0);
  state.history = [...state.history, { ts: now, cpu: Math.round(sum('cpu') * 10) / 10, memory: sum('memory') }].slice(-HISTORY);
  return { status: degraded ? 'degraded' : 'ok', events };
}
