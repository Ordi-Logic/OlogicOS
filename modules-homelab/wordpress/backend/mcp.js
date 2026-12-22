// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés). Erreurs exposées : codes seulement.
import { createClient } from './client.js';
import * as D from './data.js';
import { audit } from './state.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const api = (ctx) => createClient(ctx.instance.config, ctx, { signal: ctx.signal });
const user = (ctx) => (ctx.principal?.id ? String(ctx.principal.id) : 'mcp');

export const listPosts = (a, ctx) => guard(async () => ({ instanceId: ctx.instance.id, ...(await D.listPosts(api(ctx), { status: a.status, search: a.search, perPage: a.perPage ?? 20 })) }));

// Brouillon uniquement : aucun paramètre `status` n'est exposé, la publication reste un geste humain.
export const createDraft = (a, ctx) => guard(async () => {
  const post = await D.createPost(api(ctx), { title: a.title, content: a.content, excerpt: a.excerpt, status: 'draft' });
  await audit(ctx, ctx.instance, 'post.create', { postId: post.id, status: post.status }, user(ctx));
  return { ok: true, instanceId: ctx.instance.id, post };
});

export const listComments = (a, ctx) => guard(async () => ({ instanceId: ctx.instance.id, ...(await D.listComments(api(ctx), { status: a.status ?? 'hold', perPage: a.perPage ?? 20 })) }));

export const moderateComment = (a, ctx) => guard(async () => {
  const comment = await D.moderateComment(api(ctx), a.commentId, a.status);
  await audit(ctx, ctx.instance, 'comment.moderate', { commentId: comment.id, status: comment.status }, user(ctx));
  return { ok: true, instanceId: ctx.instance.id, comment };
});

export const listPlugins = (_a, ctx) => guard(async () => ({ instanceId: ctx.instance.id, ...(await D.listPlugins(api(ctx))) }));
