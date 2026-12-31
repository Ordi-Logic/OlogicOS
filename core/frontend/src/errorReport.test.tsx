import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ErrorBoundary } from './components/ErrorBoundary';
import { reportClientError, resetErrorReports } from './errorReport';
import { apiFetch, useAuth } from './auth/session';

vi.mock('./auth/session', async (original) => ({ ...(await original<typeof import('./auth/session')>()), apiFetch: vi.fn(() => Promise.resolve()) }));

beforeEach(() => {
  vi.mocked(apiFetch).mockClear();
  resetErrorReports();
  useAuth.setState({ user: { email: 'a@t.local', role: 'viewer' } as never });
});

test('ErrorBoundary signale le plantage d’un module, sans son message', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const Boom = (): never => { throw new TypeError('mot de passe S3cret'); };
  render(<ErrorBoundary moduleId="ping-monitor" fallback={() => <p>planté</p>}><Boom /></ErrorBoundary>);
  expect(screen.getByText('planté')).toBeInTheDocument();
  expect(apiFetch).toHaveBeenCalledTimes(1);
  const [path, init] = vi.mocked(apiFetch).mock.calls[0];
  expect(path).toBe('/api/client-errors');
  const body = (init as { json: Record<string, string> }).json;
  expect(body).toMatchObject({ name: 'TypeError', kind: 'render', moduleId: 'ping-monitor' });
  expect(Object.keys(body)).not.toContain('message');
});

test('doublons, erreurs attendues et session fermée ne sont pas envoyés', () => {
  const error = new RangeError('x');
  reportClientError(error, 'error');
  reportClientError(error, 'error');
  reportClientError(Object.assign(new Error('x'), { name: 'ApiError' }), 'rejection');
  reportClientError('texte', 'rejection');
  useAuth.setState({ user: null });
  reportClientError(new SyntaxError('y'), 'error');
  expect(apiFetch).toHaveBeenCalledTimes(1);
});
