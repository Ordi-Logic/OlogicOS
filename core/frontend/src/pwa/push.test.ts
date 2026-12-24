import { afterEach, describe, expect, it, vi } from 'vitest';
import { pushBlocker } from './push';

function browser({ secure = true, ua = 'Android', permission = 'default', registered = true, push = true } = {}) {
  vi.stubGlobal('isSecureContext', secure);
  vi.stubGlobal('Notification', { permission });
  if (push) vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('navigator', { userAgent: ua, platform: 'Linux', maxTouchPoints: 0, serviceWorker: { getRegistration: async () => (registered ? {} : undefined) } });
}

afterEach(() => vi.unstubAllGlobals());

describe('diagnostic des notifications push', () => {
  it.each([
    ['HTTP', { secure: false }, 'insecure'],
    ['iPhone non installé', { ua: 'iPhone' }, 'iosInstall'],
    ['navigateur sans push', { push: false }, 'unsupported'],
    ['permission refusée', { permission: 'denied' }, 'denied'],
    ['service worker refusé', { registered: false }, 'noWorker'],
    ['prêt', {}, null],
  ])('%s', async (_name, options, expected) => {
    browser(options);
    expect(await pushBlocker()).toBe(expected);
  });
});
