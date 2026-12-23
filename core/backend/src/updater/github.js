import { request } from 'undici';

export const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const API = 'https://api.github.com';
const MAX_JSON = 4 * 1024 * 1024;

/** Erreur à code générique (jamais d'URL, d'en-tête ni de jeton dans le message). */
export class UpdaterError extends Error {
  constructor(code, status) { super(code); this.code = code; this.statusCode = status; }
}

const headers = (token) => ({
  accept: 'application/vnd.github+json', 'user-agent': 'OlogicOS-Updater', 'x-github-api-version': '2022-11-28',
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

/** Libère un corps de réponse qu'on ne lira pas. */
const drain = (body) => body.dump?.().catch(() => {});

/**
 * GET sur l'API GitHub (hôte fixe api.github.com). `base`/`dispatcher` ne servent qu'aux tests.
 * Codes : REPO_INVALID, AUTH (401/403 sans quota épuisé), RATE_LIMIT, NOT_FOUND, UPSTREAM, TIMEOUT.
 */
export async function githubGet({ repo, path, token, accept, as = 'json', signal, base = API, dispatcher, timeoutMs = 15_000 }) {
  if (!REPO_RE.test(repo ?? '')) throw new UpdaterError('REPO_INVALID');
  try {
    const res = await request(`${base}/repos/${repo}/${path}`, {
      method: 'GET', headers: { ...headers(token), ...(accept ? { accept } : {}) }, dispatcher,
      signal: signal ?? AbortSignal.timeout(timeoutMs), headersTimeout: timeoutMs, bodyTimeout: timeoutMs,
    });
    if (res.statusCode === 200) {
      const len = Number(res.headers['content-length'] ?? 0);
      if (len > MAX_JSON) { await drain(res.body); throw new UpdaterError('UPSTREAM'); }
      return as === 'text' ? await res.body.text() : await res.body.json();
    }
    await drain(res.body);
    if (res.statusCode === 404) throw new UpdaterError('NOT_FOUND', 404);
    if (res.statusCode === 429 || (res.statusCode === 403 && res.headers['x-ratelimit-remaining'] === '0')) throw new UpdaterError('RATE_LIMIT', 429);
    if (res.statusCode === 401 || res.statusCode === 403) throw new UpdaterError('AUTH', res.statusCode);
    throw new UpdaterError('UPSTREAM', 502);
  } catch (e) {
    if (e instanceof UpdaterError) throw e;
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || /timeout/i.test(e?.code ?? '')) throw new UpdaterError('TIMEOUT', 504);
    throw new UpdaterError('UPSTREAM', 502);
  }
}

/** Liste les releases du dépôt (voir `githubGet` pour les codes d'erreur). */
export async function listReleases(opts) {
  const data = await githubGet({ ...opts, path: 'releases?per_page=30' });
  if (!Array.isArray(data)) throw new UpdaterError('UPSTREAM');
  return data;
}

/** Projection normalisée d'une release GitHub (aucun champ superflu). */
export function toRelease(r, kind) {
  return {
    tagName: r.tag_name, version: String(r.tag_name).replace(/^v/, ''), name: r.name ?? r.tag_name,
    publishedAt: r.published_at ?? null, body: String(r.body ?? '').slice(0, 60_000), htmlUrl: r.html_url ?? null,
    prerelease: !!r.prerelease, kind,
    tarballUrl: r.tarball_url ?? null,
    assets: (r.assets ?? []).map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url, apiUrl: a.url })),
  };
}
