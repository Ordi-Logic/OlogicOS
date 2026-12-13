export async function register() {
  return {
    jobs: {
      // Une instance nommée « broken » échoue : ça produit des événements warning pour les tests de notifications.
      async tick(instance, ctx) {
        if (instance.name === 'broken') throw new Error('panne simulée');
        ctx.events.emit('demo.tick', { at: Date.now() }, { instanceId: instance.id });
        return { status: 'ok' };
      },
    },
    mcp: {},
  };
}
