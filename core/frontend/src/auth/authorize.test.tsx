import { describe, expect, it } from 'vitest';
import { authorizeRequest, rememberAuthorize, takeAuthorize } from './AuthorizePage';

const ID = 'a'.repeat(43);

describe('page /authorize', () => {
  it('n’accepte qu’un identifiant de demande bien formé', () => {
    expect(authorizeRequest(`?request=${ID}`)).toBe(ID);
    for (const q of ['', '?request=x', `?request=${ID}%2F..`]) expect(authorizeRequest(q)).toBeNull();
  });
  it('retient la demande pendant un aller-retour externe, une seule fois', () => {
    window.history.replaceState(null, '', `/authorize?request=${ID}`);
    rememberAuthorize();
    window.history.replaceState(null, '', '/');
    expect(takeAuthorize()).toBe(`/authorize?request=${ID}`);
    expect(takeAuthorize()).toBeNull();
  });
});
