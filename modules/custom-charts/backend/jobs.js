// Job `refresh` par instance : signale aux widgets ouverts (Socket.io) que de nouvelles données sont disponibles.
export async function refresh(instance, ctx) {
  ctx.events.emit('custom-charts.updated', { ts: Date.now() }, { instanceId: instance.id });
  return { status: 'ok' };
}
