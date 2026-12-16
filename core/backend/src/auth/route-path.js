/**
 * Chemin sur lequel fonder TOUTE décision d'autorisation : le motif de la route résolue par le routeur.
 * `req.url` est brut alors que le routeur décode les %xx avant de router (`/%61pi/x` sert `/api/x`) : s'en servir
 * pour une garde crée un contournement. Sans route résolue (404), le chemin brut ne donne accès à aucun handler.
 */
export const guardPath = (req) => req.routeOptions?.url ?? req.url.split('?')[0];
