import { describe, it, expect } from 'vitest';
import { ssoParams } from './SsoPage';

describe('ssoParams', () => {
  const state = 'x'.repeat(40);
  it('accepte une demande bien formée', () => {
    expect(ssoParams(`?moduleId=web-server&instanceId=abc&state=${state}`)).toEqual({ moduleId: 'web-server', instanceId: 'abc', state });
  });
  it('refuse module, instance ou état invalides', () => {
    expect(ssoParams(`?moduleId=Web_Server&instanceId=abc&state=${state}`)).toBeNull();
    expect(ssoParams(`?moduleId=web-server&state=${state}`)).toBeNull();
    expect(ssoParams('?moduleId=web-server&instanceId=abc&state=court')).toBeNull();
    expect(ssoParams('')).toBeNull();
  });
});
