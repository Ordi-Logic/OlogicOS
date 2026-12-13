import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, ApiError, getAccessToken, login, logout, refreshSession, useAuth } from './session';

const user = { id: 'u', email: 'a@b.c', role: 'admin', locale: 'fr', theme: 'ologicos-dark' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await logout();
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('session', () => {
  it('login : jeton en mémoire seulement, jamais dans le stockage', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { accessToken: 'T1', user }));
    await login('a@b.c', 'pw');
    expect(getAccessToken()).toBe('T1');
    expect(useAuth.getState().status).toBe('authed');
    expect(JSON.stringify({ ...localStorage })).not.toContain('T1');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('T1');
  });

  it('login refusé : ApiError, pas de session', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { message: 'Identifiants invalides' }));
    await expect(login('a@b.c', 'x')).rejects.toMatchObject({ status: 401, message: 'Identifiants invalides' });
    expect(useAuth.getState().status).toBe('anon');
  });

  it('refresh en single-flight : N appels simultanés = 1 seule requête', async () => {
    fetchMock.mockImplementation(async () => json(200, { accessToken: 'T2', user }));
    const r = await Promise.all([refreshSession(), refreshSession(), refreshSession()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.every((u) => u?.id === 'u')).toBe(true);
    expect(getAccessToken()).toBe('T2');
  });

  it('401 → un renouvellement puis un seul nouvel essai avec le nouveau jeton', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, {}))
      .mockResolvedValueOnce(json(200, { accessToken: 'T3', user }))
      .mockResolvedValueOnce(json(200, { ok: true }));
    await expect(apiFetch('/api/x')).resolves.toEqual({ ok: true });
    const retry = fetchMock.mock.calls[2]!;
    expect(new Headers((retry[1] as RequestInit).headers).get('authorization')).toBe('Bearer T3');
  });

  it('refresh échoué : ApiError 401 et session fermée, pas de boucle', async () => {
    fetchMock.mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(401, {}));
    await expect(apiFetch('/api/x')).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useAuth.getState().status).toBe('anon');
  });

  it('erreurs de validation : détails exposés', async () => {
    fetchMock.mockResolvedValueOnce(json(400, { message: 'Invalide', details: ['a', 'b'] }));
    await expect(apiFetch('/api/x', { method: 'POST', json: {} })).rejects.toMatchObject({ status: 400, details: ['a', 'b'] });
  });

  it('logout vide la session même hors ligne', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { accessToken: 'T4', user }));
    await login('a@b.c', 'pw');
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await logout();
    expect(getAccessToken()).toBeNull();
    expect(useAuth.getState().user).toBeNull();
  });
});
