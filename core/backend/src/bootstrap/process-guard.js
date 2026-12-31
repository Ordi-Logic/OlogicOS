/**
 * Filets du processus serveur : une erreur non gérée ne doit pas couper tout le serveur sans trace, et un arrêt demandé
 * (conteneur, systemd, mise à jour) doit fermer proprement (hooks `onClose`, nœud maître) avant de quitter.
 */

/** Jamais le message de l'erreur : il peut contenir un secret (URI avec mot de passe, commande…). Nom, code et pile d'appels suffisent. */
export function describeError(err) {
  const frames = String(err?.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 12).join('\n');
  const code = typeof err?.code === 'string' || typeof err?.code === 'number' ? ` (${err.code})` : '';
  return `${err?.name ?? typeof err}${code}${frames ? `\n${frames}` : ''}`;
}

/**
 * `signals: false` pour les rôles qui gèrent eux-mêmes leur arrêt (satellite, maître secondaire).
 * `timeoutMs` reste sous les 10 s que Docker laisse avant SIGKILL.
 * `attach(handle)` : fournit le serveur à fermer (`{ close() }`) une fois démarré.
 */
export function installProcessGuard({ signals = true, log = console, proc = process, exit = (c) => process.exit(c), timeoutMs = 8000 } = {}) {
  let handle = null;
  let stopping = false;
  let pending = null;

  /** Signale l'erreur au serveur démarré (`handle.app.reportError`) ; ne lève jamais. */
  const report = (err) => {
    try {
      pending = handle?.app?.reportError?.({ source: 'process', name: err?.name, code: err?.code, stack: err?.stack });
      pending?.catch?.(() => {});
    } catch { /* le signalement ne doit pas aggraver l'erreur */ }
  };

  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => { log.error?.('Arrêt trop long : fin forcée du processus.'); exit(1); }, timeoutMs);
    Promise.resolve(pending)
      .catch(() => {})
      .then(() => handle?.close())
      .catch((e) => log.error?.(`Fermeture incomplète : ${describeError(e)}`))
      .finally(() => { clearTimeout(deadline); exit(code); });
  };

  proc.on('unhandledRejection', (reason) => { log.error?.(`Promesse rejetée non gérée (le serveur continue) : ${describeError(reason)}`); report(reason); });
  // Après une exception non interceptée, l'état du processus n'est plus sûr : on ferme et on laisse le superviseur relancer.
  proc.on('uncaughtException', (err) => { log.error?.(`Exception non interceptée, arrêt du serveur : ${describeError(err)}`); report(err); stop(1); });
  if (signals) for (const s of ['SIGTERM', 'SIGINT']) proc.on(s, () => { log.info?.(`${s} reçu : arrêt du serveur.`); stop(0); });

  return { attach(h) { handle = h; } };
}
