import { performCheck } from './check.js';

// Job planifié par instance : retourne l'état pour mettre à jour l'instance (ok | degraded | down).
export async function check(instance, ctx) {
  const { status } = await performCheck(instance, ctx);
  return { status };
}
