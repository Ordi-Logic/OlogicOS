import ssh2 from 'ssh2';

/** Paire ed25519 pour les tests. ssh2 produit ~0,4 % de clés privées qu'il ne sait pas relire : on retire jusqu'à en avoir une valide. */
export function ed25519KeyPair() {
  for (;;) {
    const keys = ssh2.utils.generateKeyPairSync('ed25519');
    if (!(ssh2.utils.parseKey(keys.private) instanceof Error) && !(ssh2.utils.parseKey(keys.public) instanceof Error)) return keys;
  }
}
