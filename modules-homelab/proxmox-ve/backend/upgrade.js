// Installation des mises à jour d'un nœud par SSH (l'API Proxmox ne le permet pas avec un jeton).
//  - scripts FIXES : aucune valeur utilisateur n'y entre, à part un identifiant d'exécution généré ici ;
//  - le travail tourne dans une unité systemd transitoire : une coupure SSH ou un redémarrage d'OlogicOS n'interrompt pas dpkg ;
//  - la clé d'hôte est épinglée au premier usage, par nœud ; les erreurs exposées sont des codes.
import { randomBytes } from 'node:crypto';
import { createClient, ProxError } from './client.js';
import { stateOf, loadValue, saveValue, dropValue } from './state.js';
import { readNode, annotate } from './updates.js';
import * as V from './validate.js';

const EV = 'proxmox-ve';
export const UNIT = 'ologicos-pve-upgrade';
const DIR = '/var/lib/ologicos-pve-upgrade';

/** Script exécuté par systemd sur le nœud. Code 90 = refus : la simulation retirerait Proxmox lui-même. */
export const JOB = `#!/bin/sh
d=${DIR}
exec >"$d/log" 2>&1
finish() { echo "$1" > "$d/rc"; exit "$1"; }
export DEBIAN_FRONTEND=noninteractive LC_ALL=C APT_LISTCHANGES_FRONTEND=none
apt-get update || finish $?
sim=$(apt-get -s dist-upgrade) || finish $?
if printf '%s\\n' "$sim" | grep -Eq '^Remv (proxmox-ve|pve-manager)( |$)'; then
  echo "OlogicOS: dist-upgrade would remove proxmox-ve or pve-manager. Nothing was installed."
  finish 90
fi
apt-get -y -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold dist-upgrade </dev/null
finish $?
`;

// Le job passe par un fichier : systemd-run interpréterait les `$` d'une commande donnée en argument.
export const startScript = (runId) => `d=${DIR}
command -v systemd-run >/dev/null 2>&1 || { echo '@@err NO_SYSTEMD'; exit 0; }
if systemctl is-active --quiet ${UNIT}.service; then echo '@@err update_in_progress'; exit 0; fi
mkdir -p "$d" && chmod 700 "$d" || { echo '@@err START_FAILED'; exit 0; }
rm -f "$d/rc"
: > "$d/log"
echo ${runId} > "$d/run"
cat > "$d/job.sh" <<'OLOGICOS_JOB'
${JOB}OLOGICOS_JOB
systemd-run --quiet --collect --unit=${UNIT} /bin/sh "$d/job.sh" || { echo '@@err START_FAILED'; exit 0; }
echo '@@started'
`;

export const STATUS = `d=${DIR}
echo "@@run $(cat "$d/run" 2>/dev/null)"
if systemctl is-active --quiet ${UNIT}.service; then echo '@@active 1'; else echo '@@active 0'; fi
echo "@@rc $(cat "$d/rc" 2>/dev/null)"
echo '@@log'
tail -n 200 "$d/log" 2>/dev/null
exit 0
`;

export function parseStatus(stdout) {
  const s = String(stdout);
  const i = s.search(/^@@log$/m);
  const head = i < 0 ? s : s.slice(0, i);
  const runId = /^@@run ([a-z0-9]+)$/m.exec(head)?.[1] ?? null;
  const rc = /^@@rc (\d+)$/m.exec(head)?.[1];
  const exitCode = rc === undefined ? null : Number(rc);
  let state = 'idle';
  if (/^@@active 1$/m.test(head)) state = 'running';
  else if (exitCode === 0) state = 'success';
  else if (exitCode !== null) state = 'failed';
  else if (runId) state = 'interrupted';
  return { state, runId, exitCode, log: i < 0 ? '' : s.slice(i).replace(/^@@log\n?/, '') };
}

export const sshConfigured = (cfg) => !!(cfg.sshPassword || cfg.sshPrivateKey);

const locks = new Set();
const pinKey = (node) => `hostkey:${node}`;
const runKey = (node) => `install:${node}`;

/** Nœud seul : l'hôte de l'instance. Cluster : l'adresse annoncée par /cluster/status. */
async function addressOf(api, cfg, node) {
  const rows = await api.get('cluster/status');
  const nodes = (Array.isArray(rows) ? rows : []).filter((r) => r.type === 'node');
  const row = nodes.find((r) => r.name === node);
  if (!row) throw new ProxError('NOT_FOUND');
  if (nodes.length === 1) return String(cfg.host).trim();
  if (!row.ip) throw new ProxError('NO_NODE_ADDRESS');
  return String(row.ip);
}

async function targetOf(ctx, instance, node, { pinNew }) {
  const cfg = instance.config;
  if (!sshConfigured(cfg)) throw new ProxError('SSH_NOT_CONFIGURED');
  V.checkNode(node);
  const host = await addressOf(createClient(cfg, ctx), cfg, node);
  const port = Number(cfg.sshPort) || 22;
  let pin = await loadValue(ctx, instance.id, pinKey(node));
  if (!pin) {
    if (!pinNew) return null;
    pin = (await ctx.connectors.ssh.hostKey({ host, port })).sha256;
    await saveValue(ctx, instance.id, pinKey(node), pin);
  }
  return {
    host, port, username: cfg.sshUsername || 'root', hostKeySha256: pin,
    ...(cfg.sshPrivateKey ? { privateKey: cfg.sshPrivateKey } : {}), ...(cfg.sshPassword ? { password: cfg.sshPassword } : {}),
  };
}

async function exec(ctx, target, script) {
  const q = ctx.connectors.ssh.shellQuote;
  const command = `${target.username === 'root' ? '' : 'sudo -n -- '}sh -c ${q(script)}`;
  let r;
  try { r = await ctx.connectors.ssh.exec(target, command, { timeoutMs: 30_000, maxBytes: 512 * 1024 }); }
  catch (e) { throw new ProxError(e.code ?? 'CONNECT'); }
  if (r.code !== 0) throw new ProxError(/sudo:/.test(r.stderr) ? 'SUDO_DENIED' : 'SSH_COMMAND_FAILED');
  return r.stdout;
}

/** Lance `apt-get dist-upgrade` sur le nœud et rend la main tout de suite. */
export async function startInstall(ctx, instance, node) {
  const lock = `${instance.id}:${node}`;
  if (locks.has(lock)) throw new ProxError('update_in_progress');
  locks.add(lock);
  try {
    const target = await targetOf(ctx, instance, node, { pinNew: true });
    const runId = randomBytes(8).toString('hex');
    const st = stateOf(instance.id);
    // Marqueur posé AVANT le lancement : si la réponse SSH se perd, le collecteur suivra quand même l'exécution.
    const previous = st.installs.get(node);
    st.installs.set(node, runId);
    await saveValue(ctx, instance.id, runKey(node), runId);
    const out = await exec(ctx, target, startScript(runId));
    const err = /^@@err (\w+)$/m.exec(out)?.[1];
    if (err || !/^@@started$/m.test(out)) {
      if (err === 'update_in_progress' && previous) { st.installs.set(node, previous); await saveValue(ctx, instance.id, runKey(node), previous); }
      else { st.installs.delete(node); await dropValue(ctx, instance.id, runKey(node)); }
      throw new ProxError(err ?? 'START_FAILED');
    }
    return { node, runId, state: 'running' };
  } finally { locks.delete(lock); }
}

/** État de la dernière installation du nœud. Émet l'événement de fin une seule fois. */
export async function installStatus(ctx, instance, node) {
  const target = await targetOf(ctx, instance, node, { pinNew: false });
  if (!target) return { node, state: 'idle', runId: null, exitCode: null, log: '' }; // jamais lancé depuis OlogicOS
  const s = parseStatus(await exec(ctx, target, STATUS));
  const st = stateOf(instance.id);
  const open = st.installs.get(node) ?? (await loadValue(ctx, instance.id, runKey(node)));
  if (open && s.state !== 'running') {
    st.installs.delete(node);
    await dropValue(ctx, instance.id, runKey(node));
    const ok = s.state === 'success' && s.runId === open;
    const emit = (type, severity) => ctx.events.emit(`${EV}.${type}`,
      { node, exitCode: s.runId === open ? s.exitCode : null, entity: { type: 'host', id: node, name: node } },
      { instanceId: instance.id, severity, persist: true });
    if (ok) { emit('update-finished', 'info'); emit('update-recovered', 'info'); } // le second referme un incident « update-failed »
    else emit('update-failed', 'warning');
    await readNode(createClient(instance.config, ctx), ctx, instance, node);
    annotate(st.snapshot, st.updates);
  }
  return { node, ...s };
}

/** Appelé par le collecteur : suit les installations ouvertes, même si personne ne regarde l'interface. */
export async function watchInstalls(ctx, instance, snapshot) {
  if (!sshConfigured(instance.config)) return;
  const st = stateOf(instance.id);
  if (!st.installsLoaded) {
    for (const n of snapshot.nodes) {
      const id = await loadValue(ctx, instance.id, runKey(n.name));
      if (id) st.installs.set(n.name, id);
    }
    st.installsLoaded = true;
  }
  for (const node of [...st.installs.keys()]) {
    if (locks.has(`${instance.id}:${node}`)) continue;
    try { await installStatus(ctx, instance, node); } catch { /* nœud injoignable pour l'instant : on réessaie */ }
  }
}

export async function forgetHostKey(ctx, instance, node) {
  await dropValue(ctx, instance.id, pinKey(V.checkNode(node)));
  return { ok: true };
}
