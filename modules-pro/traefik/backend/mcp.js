import { bound } from './bound.js';

const inst = (ctx) => ctx.getInstance(String(ctx.instance.id ?? ctx.instance._id));
const run = async (ctx, fn) => fn(bound(ctx).service, await inst(ctx));

export const getStatus = (args, ctx) => run(ctx, (s, i) => s.status(i));
export const listLiveRoutes = (args, ctx) => run(ctx, (s, i) => s.live(i));
export const listObjects = (args, ctx) => run(ctx, async (s, i) => ({ objects: await s.listObjects(i) }));
export const apply = (args, ctx) => run(ctx, (s, i) => s.apply(i, { onlyIfChanged: true }));
export const addRouter = (args, ctx) => run(ctx, async (s, i) => {
  // Service créé avec le routeur : un assistant décrit « ce nom → cette URL » en un appel.
  if (args.url) await s.saveObject(i, 'service', { name: args.service ?? args.name, urls: [args.url] });
  await s.saveObject(i, 'router', { ...args, service: args.service ?? args.name });
  return s.apply(i, { onlyIfChanged: true });
});
export const deleteRouter = (args, ctx) => run(ctx, async (s, i) => {
  await s.deleteObject(i, 'router', args.name);
  return s.apply(i, { onlyIfChanged: true });
});
