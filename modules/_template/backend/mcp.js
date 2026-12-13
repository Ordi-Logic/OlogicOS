// Le cœur résout instanceId -> instance avant d'appeler le handler.
export async function getStatus(args, ctx) {
  return { instanceId: ctx.instance._id, status: ctx.instance.status };
}
