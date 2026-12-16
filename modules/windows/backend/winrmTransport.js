// Transport WinRM : délègue WS-Man/PSRP au connecteur du cœur. Le nom de configuration devient le ResourceURI
// http://schemas.microsoft.com/powershell/<nom> (point de terminaison JEA).
export async function runSections(ctx, cfg, sections, { timeoutMs = 60_000, signal } = {}) {
  const results = await ctx.connectors.winrm.run({
    host: cfg.host, port: cfg.winrm.port, useSsl: cfg.winrm.useSsl, username: cfg.username, password: cfg.password,
    auth: cfg.winrm.auth, insecure: cfg.winrm.insecure, certSha256: cfg.winrm.certSha256, configurationName: cfg.winrm.configurationName,
  }, sections.map((s) => s.commands), { timeoutMs, signal });
  return Object.fromEntries(sections.map((s, i) => [s.key, { text: (results[i]?.output ?? []).join(''), errors: results[i]?.errors ?? [] }]));
}

/** Empreinte du certificat présenté, pour proposer l'épinglage. */
export async function fingerprint(ctx, cfg) {
  if (!cfg.winrm.useSsl) return null;
  return ctx.connectors.winrm.certFingerprint({ host: cfg.host, port: cfg.winrm.port }).catch(() => null);
}
