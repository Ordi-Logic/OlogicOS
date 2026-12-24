/**
 * Étapes propres à la cible « nouveau LXC » du déploiement d'instances : la machine est créée par le fournisseur
 * (`hostProvisioner`) d'un module déclarant `federation.hostProvision`, puis installée comme une cible SSH ordinaire.
 * Le cœur ne connaît aucun hyperviseur. Le mot de passe root et la clé générée ne sont jamais journalisés.
 */
import { DeployError } from '../deploy-common.js';
import { canSee } from '../auth/ownership.js';
import { canAccessModule } from '../auth/access.js';
import { generateSshKeyPair } from '../vault/generators.js';

const DEFAULTS = { cores: 2, memoryMiB: 2048, diskGiB: 8 };
const PASSWORD = /^[^\x00-\x1f\x7f]{8,128}$/;

/** Codes du fournisseur → codes génériques du déploiement. */
const PROVIDER_CODES = { AUTH: 'PVE_AUTH', FORBIDDEN: 'PVE_FORBIDDEN', vmid_taken: 'VMID_TAKEN', no_ip: 'LXC_NO_IP', invalid_input: 'INVALID_PARAMS', invalid_request: 'INVALID_PARAMS' };

/** Préparation d'un Debian/Ubuntu neuf ; `docker` ajoute Docker par son script officiel. */
export const prepareScript = (docker) => `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=5 update -qq
apt-get -o Acquire::Retries=5 install -y -qq curl ca-certificates gnupg
${docker ? `if ! command -v docker >/dev/null 2>&1; then
  T=$(mktemp -d); curl -fsSL https://get.docker.com -o "$T/get-docker.sh"; sh "$T/get-docker.sh"; rm -rf "$T"
fi
systemctl enable --now docker
` : ''}`;

export const hostnameOf = (name) => String(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '') || 'ologicos';

export function createLxcSteps({ registry, instances, connectors, vault, license, sleep, sshWaitMs, installTimeoutMs }) {
  const providers = () => [...registry.values()].filter((e) => e.status === 'loaded' && e.manifest?.federation?.hostProvision && e.handlers?.hostProvisioner);

  async function providerOf(instanceId) {
    const inst = await instances.get(instanceId).catch(() => null);
    const provider = inst && providers().find((e) => e.moduleId === inst.moduleId)?.handlers.hostProvisioner;
    if (!provider) throw new DeployError('NOT_FOUND', 404);
    return provider;
  }

  async function targets({ user = null } = {}) {
    const out = [];
    for (const { moduleId } of providers()) {
      if (user && !canAccessModule(user, moduleId)) continue;
      for (const i of await instances.list({ moduleId })) {
        if (i.enabled === false || (user && !canSee(user, i))) continue;
        out.push({ kind: 'lxc', instanceId: String(i._id ?? i.id), name: i.name, host: i.config?.host ?? null, module: moduleId });
      }
    }
    return out;
  }

  async function options(instanceId, { node } = {}) {
    const provider = await providerOf(instanceId);
    try { return await provider.options(instanceId, { node }); }
    catch (e) { throw new DeployError(PROVIDER_CODES[e?.code] ?? 'PVE_UNREACHABLE', 502); }
  }

  /** Vérifications faites AVANT de créer quoi que ce soit ; renvoie la demande complétée. */
  async function prepare({ recipe, input, user, name, managed = true }) {
    // La clé générée est rangée dans le coffre de l'appelant : sans coffre ni utilisateur, pas de création.
    if (!vault || !user) throw new DeployError('VAULT_UNAVAILABLE', 409);
    if (!input || typeof input !== 'object' || !PASSWORD.test(input.password ?? '')) throw new DeployError('INVALID_PARAMS', 400);
    for (const k of ['node', 'ostemplate', 'storage', 'bridge']) if (typeof input[k] !== 'string' || !input[k]) throw new DeployError('INVALID_PARAMS', 400);
    if (managed && !recipe.draft && license && !(await license.canAddInstance()).ok) throw new DeployError('LICENSE_LIMIT', 402);
    const d = { ...DEFAULTS, ...recipe.lxc };
    return { ...input, hostname: input.hostname || hostnameOf(name), cores: input.cores ?? d.cores, memory: input.memory ?? d.memoryMiB, diskGiB: input.diskGiB ?? d.diskGiB };
  }

  /** Attend que sshd réponde, épingle la clé d'hôte, puis vérifie la connexion par clé. */
  async function waitSsh(conn) {
    const deadline = Date.now() + sshWaitMs;
    for (;;) {
      try {
        const { sha256 } = await connectors.ssh.hostKey(conn);
        const pinned = { ...conn, hostKeySha256: sha256 };
        if ((await connectors.ssh.exec(pinned, 'true', { timeoutMs: 20_000 })).code === 0) return pinned;
      } catch (e) {
        if (e?.code === 'AUTH') throw new DeployError('SSH_AUTH', 502);
      }
      if (Date.now() > deadline) throw new DeployError('SSH_UNREACHABLE', 502);
      await sleep(3000);
    }
  }

  async function provision({ target, spec, method, user, name, step, jlog, internal }) {
    const provider = await providerOf(target.instanceId);
    const userId = String(user._id ?? user.id);
    const { privateKey, publicKey } = await generateSshKeyPair({ comment: 'ologicos-deploy' });
    internal.generatedKey = privateKey; // masquée dans le journal
    step('provision', 8);
    let ref;
    try {
      ref = await provider.create(target.instanceId, { ...spec, sshKeys: publicKey }, {
        userId,
        onCreated: (r) => { internal.cleanup = { kind: 'lxc', instanceId: target.instanceId, ref: r, vaultId: null }; },
      });
    } catch (e) {
      jlog.add(`création du LXC : ${String(e?.code ?? 'ERROR')}\n`);
      throw new DeployError(PROVIDER_CODES[e?.code] ?? 'LXC_CREATE_FAILED', 502);
    }
    jlog.add(`LXC ${ref.vmid} (${ref.hostname}) créé sur ${ref.node}, adresse ${ref.ip}\n`);
    // Rangée tout de suite : la machine reste accessible même si l'installation échoue.
    try {
      const entry = await vault.create(user, { type: 'ssh_key', label: `LXC ${ref.vmid} — ${name}`.slice(0, 80), secretPayload: { username: 'root', privateKey, publicKey } });
      internal.cleanup.vaultId = entry.id;
    } catch { throw new DeployError('VAULT_UNAVAILABLE', 500); }
    step('boot', 18);
    const conn = await waitSsh({ host: ref.ip, port: 22, username: 'root', privateKey });
    step('prepare', 25);
    const r = await connectors.ssh.exec(conn, 'bash -s', { timeoutMs: installTimeoutMs, stdin: prepareScript(method === 'docker' || method === 'compose'), maxBytes: 64 * 1024, onData: (t) => jlog.add(t) })
      .catch(() => { throw new DeployError('SSH_UNREACHABLE', 502); });
    jlog.flush(); jlog.add(`[préparation exit ${r.code}]\n`);
    if (r.code !== 0) throw new DeployError('LXC_PREPARE_FAILED', 502);
    return { kind: 'ssh', instanceId: target.instanceId, conn };
  }

  async function cleanup(c, { user = null } = {}) {
    const provider = await providerOf(c.instanceId);
    try { await provider.destroy(c.instanceId, c.ref, { userId: user ? String(user._id ?? user.id) : null }); }
    catch { throw new DeployError('CLEANUP_FAILED', 502); }
    if (c.vaultId && user) await vault.remove(user, c.vaultId).catch(() => {});
  }

  return { targets, options, prepare, provision, cleanup };
}
