import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

type Strategy = (u: URL, method: string, mode: string, origin: string) => string;
const src = readFileSync(`${process.cwd()}/public/sw.js`, 'utf8');
const mod = { exports: {} as { strategyFor: Strategy } };
new Function('module', 'self', src.replace(/self\.addEventListener/g, '(()=>{})'))(mod, { addEventListener() {}, location: { origin: 'https://x' } });
const s = (path: string, method = 'GET', mode = 'cors') => mod.exports.strategyFor(new URL(path, 'https://x'), method, mode, 'https://x');

describe('service worker : règles réseau', () => {
  it('ne touche jamais /api, /mcp ni /socket.io', () => {
    for (const p of ['/api/instances', '/api/modules/x/y?a=1', '/mcp', '/socket.io/?EIO=4', '/api', '/oauth/authorize?client_id=x', '/_ologicos/x/callback', '/.well-known/openid-configuration']) expect(s(p)).toBe('bypass');
    expect(s('/api/instances', 'GET', 'navigate')).toBe('bypass');
  });
  it('ignore les requêtes non-GET et cross-origin', () => {
    expect(s('/assets/a.js', 'POST')).toBe('bypass');
    expect(mod.exports.strategyFor(new URL('https://autre/assets/a.js'), 'GET', 'cors', 'https://x')).toBe('bypass');
  });
  it('met en cache uniquement les statiques', () => {
    expect(s('/', 'GET', 'navigate')).toBe('navigate');
    expect(s('/assets/index-abc.js')).toBe('immutable');
    expect(s('/icons/icon-192.png')).toBe('revalidate');
  });
});

type Handler = (event: unknown) => void;
function worker(clients: unknown[]) {
  const handlers: Record<string, Handler> = {};
  const shown: [string, { body: string }][] = [];
  const opened: string[] = [];
  new Function('self', src)({
    addEventListener: (type: string, h: Handler) => { handlers[type] = h; },
    registration: { showNotification: async (title: string, options: { body: string }) => { shown.push([title, options]); } },
    clients: { matchAll: async () => clients, openWindow: async (url: string) => { opened.push(url); } },
  });
  const run = async (type: string, event: object) => { let done: Promise<unknown> | undefined; handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => { done = p; } }); await done; };
  return { run, shown, opened };
}

describe('service worker : notifications push', () => {
  it('affiche la charge reçue, même illisible', async () => {
    const w = worker([]);
    await w.run('push', { data: { json: () => ({ title: 'Lab — Erreur', body: 'm1.down' }) } });
    await w.run('push', { data: { json: () => { throw new Error('x'); } } });
    expect(w.shown.map(([t, o]) => [t, o.body])).toEqual([['Lab — Erreur', 'm1.down'], ['OlogicOS', '']]);
  });

  it('au toucher : réactive l’application ouverte, sinon l’ouvre sur l’historique', async () => {
    const sent: unknown[] = [];
    let focused = false;
    const open = worker([{ postMessage: (m: unknown) => sent.push(m), focus: async () => { focused = true; } }]);
    await open.run('notificationclick', { notification: { close: () => {} } });
    expect([sent, focused, open.opened]).toEqual([[{ type: 'ologicos:open-events' }], true, []]);
    const closed = worker([]);
    await closed.run('notificationclick', { notification: { close: () => {} } });
    expect(closed.opened).toEqual(['/?open=events']);
  });

  const decide = { url: '/api/modules/ologicos-copilot/actions/a1', token: 'jeton', results: { approve: 'Approuvée', reject: 'Refusée', gone: 'Expirée', failed: 'Échec' } };
  const notification = (data: object) => ({ title: 'T', tag: 'action:a1', data, close: () => {} });
  const url = '/?open=ologicos-copilot&ref=a1';

  it('bouton : envoie le jeton sans cookie et affiche le résultat', async () => {
    for (const [status, body] of [[200, 'Approuvée'], [404, 'Expirée'], [500, 'Échec']] as const) {
      const fetch = vi.fn(async () => new Response('{}', { status }));
      vi.stubGlobal('fetch', fetch);
      const w = worker([]);
      await w.run('notificationclick', { action: 'approve', notification: notification({ url, decide }) });
      expect(fetch).toHaveBeenCalledWith(decide.url, expect.objectContaining({ method: 'POST', credentials: 'omit', body: JSON.stringify({ token: 'jeton', action: 'approve' }) }));
      expect([w.shown.map(([, o]) => o.body), w.opened]).toEqual([[body], []]);
    }
    vi.unstubAllGlobals();
  });

  it('n’appelle qu’une adresse de décision du même serveur, et n’ouvre qu’un lien connu', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const w = worker([]);
    await w.run('notificationclick', { action: 'approve', notification: notification({ url: 'https://autre/', decide: { ...decide, url: 'https://autre/api' } }) });
    await w.run('notificationclick', { notification: notification({ url }) });
    expect(fetch).not.toHaveBeenCalled();
    expect(w.opened).toEqual(['/?open=events', url]);
    vi.unstubAllGlobals();
  });
});
