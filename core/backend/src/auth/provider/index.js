import { createIdpService, FEATURE } from './service.js';
import { createSigningKeys } from './keys.js';
import { oidcRoutes } from './oidc-routes.js';
import { forwardRoutes } from './forward-routes.js';
import { idpAppRoutes } from './app-routes.js';

/** Fournisseur SSO (OpenID Connect et forward-auth), fonctionnalité sous licence `sso-provider`. */
export async function registerSsoProvider(app, { repos, crypto }) {
  const service = createIdpService({
    repo: repos.idp, users: repos.users, groups: repos.groups ?? null, refreshTokens: repos.refreshTokens,
    licensed: () => app.license?.hasFeature(FEATURE) ?? true,
    publicUrl: () => app.systemSettings?.get().general.publicUrl ?? '',
  });
  const keys = createSigningKeys({ repo: repos.idp.keys, crypto });
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  await app.register(oidcRoutes, { service, keys, audit });
  await app.register(forwardRoutes, { service, locks: app.sessionLocks, audit });
  await app.register(idpAppRoutes, { service, audit });
  return service;
}
