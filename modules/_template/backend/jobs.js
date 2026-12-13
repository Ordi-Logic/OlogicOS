// Exécuté par le scheduler pour chaque instance activée.
export async function collect(instance, ctx) {
  ctx.events.emit('template.collected', { at: Date.now() }, { instanceId: instance.id });
  return { status: 'ok' }; // optionnel : met à jour l'état de l'instance (ok | degraded | down)
}
