// État en mémoire par instance : anneau d'échantillons + compteurs de transition.
// (Volontairement non persisté : l'historique long terme viendra avec ctx.db une fois validé sur une vraie base.)
const MAX_SAMPLES = 120;
const MAX_INSTANCES = 500;
const states = new Map();

export function stateOf(instanceId) {
  let s = states.get(instanceId);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { samples: [], status: 'unknown', failures: 0 };
    states.set(instanceId, s);
  }
  return s;
}

export function pushSample(instanceId, sample) {
  const s = stateOf(instanceId);
  s.samples.push(sample);
  if (s.samples.length > MAX_SAMPLES) s.samples.shift();
  return s;
}

export function forget(instanceId) { states.delete(instanceId); }

const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : null;

export function statsOf(samples) {
  const lat = samples.filter((x) => x.ok && x.latencyMs != null).map((x) => x.latencyMs).sort((a, b) => a - b);
  return {
    count: samples.length,
    uptimePct: samples.length ? Math.round((samples.filter((x) => x.ok).length / samples.length) * 1000) / 10 : null,
    avgMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null,
    p95Ms: pct(lat, 0.95),
    maxMs: lat.length ? lat[lat.length - 1] : null,
  };
}
