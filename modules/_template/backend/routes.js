// Routes montées sous /api/modules/<moduleId> (JWT exigé par le cœur).
export async function createRoutes({ router }) {
  router.post('/test-connection', async (req) => {
    // TODO : tester la connexion via ctx.connectors
    return { ok: true };
  });
}
