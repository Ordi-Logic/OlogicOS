#!/usr/bin/env node
// Diagnostic CLI d'un équipement réseau (module network-devices) : rejoue la connexion étape par étape et affiche
// le dialogue reçu (jamais ce qui est envoyé : identifiants masqués). Aucun secret en argument :
//   read -rs ND_PASSWORD; export ND_PASSWORD; ND_HOST=192.168.40.1 ND_USER=admin node scripts/diagnose-network-device.mjs
// Variables : ND_HOST, ND_USER, ND_PASSWORD, ND_ENABLE (optionnel), ND_MODEL (défaut cisco-sg350x-48p), ND_PORT (22), ND_TELNET=1.
import { createSshConnector } from '../core/backend/src/connectors/ssh.js';
import { createTelnetConnector } from '../core/backend/src/connectors/telnet.js';
import { SEED_MODELS } from '../modules-pro/network-devices/backend/seed.js';
import { driverFor } from '../modules-pro/network-devices/backend/drivers/index.js';
import { openCli } from '../modules-pro/network-devices/backend/session.js';

const env = process.env;
if (!env.ND_HOST || !env.ND_USER || !env.ND_PASSWORD) { console.error('ND_HOST, ND_USER et ND_PASSWORD sont requis.'); process.exit(2); }
const model = SEED_MODELS.find((m) => m.modelId === (env.ND_MODEL ?? 'cisco-sg350x-48p'));
if (!model) { console.error('ND_MODEL inconnu'); process.exit(2); }
const driver = driverFor(model.osFamily);
const show = (s) => JSON.stringify(s);
const mask = (s) => String(s).split(env.ND_PASSWORD).join('<password>');

// Enveloppe d'une session brute : trace les données reçues et les écritures (mot de passe masqué).
const traced = (raw) => ({
  write: (s) => { console.log('  → write', show(mask(s))); raw.write(s); },
  writeln: (s) => { console.log('  → writeln', show(s === env.ND_PASSWORD || s === env.ND_ENABLE ? '<secret>' : s)); raw.writeln(s); },
  expect: async (re, o) => {
    try { const r = await raw.expect(re, o); console.log('  ← reçu', show(mask(r.output).slice(-300)), '\n    motif', show(re.source.slice(0, 60) + '…'), 'a répondu', show(mask(r.match))); return r; }
    catch (e) { console.log('  ✖ expect', e.code, '(motif', show(re.source.slice(0, 60) + '…)')); throw e; }
  },
  close: () => raw.close(),
});
const ssh = createSshConnector({ log: { warn: (_, m) => console.log('  [ssh]', m) } });
const telnet = createTelnetConnector();
const connectors = {
  ssh: { shell: async (t) => traced(await ssh.shell(t)) },
  telnet: { open: async (t) => traced(await telnet.open(t)) },
};
const cfg = { host: env.ND_HOST, sshPort: Number(env.ND_PORT ?? 22), telnetPort: 23, username: env.ND_USER, password: env.ND_PASSWORD, enablePassword: env.ND_ENABLE, useCliSsh: env.ND_TELNET !== '1', useCliTelnet: env.ND_TELNET === '1' };
console.log(`Modèle ${model.modelId} (${model.osFamily}) — ${cfg.useCliSsh ? 'SSH' : 'Telnet'} ${cfg.host}`);
let code = 0;
try {
  const cli = await openCli(cfg, driver, { connectors }, { timeoutMs: 12_000 });
  console.log(`\n✔ Session ouverte (mode privilégié : ${cli.privileged}). Commandes de lecture :`);
  for (const key of ['status', 'poe', 'vlans', 'mac']) {
    const cmd = driver.cmd[key]; if (!cmd) continue;
    try { const out = await cli.run(cmd); const n = out.split('\n').length; console.log(`  ✔ ${cmd} — ${n} ligne(s)${driver.parse[key] ? `, ${driver.parse[key](out).length ?? Object.keys(driver.parse[key](out)).length} entrée(s) analysée(s)` : ''}`); if (!driver.parse[key]?.(out)?.length && !Object.keys(driver.parse[key]?.(out) ?? {}).length) console.log('    (sortie non reconnue par le parseur) début :', show(mask(out).slice(0, 400))); }
    catch (e) { console.log(`  ✖ ${cmd} — ${e.code ?? e.message}`); }
  }
  cli.close();
} catch (e) { console.log(`\n✖ Échec de l'ouverture de session : ${e.code ?? e.message}`); code = 1; }
await ssh.close(); await telnet.close();
process.exit(code);
