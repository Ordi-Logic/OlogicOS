// Stacks Compose déployées sur le Swarm (services `<stack>_<service>`, label com.docker.stack.namespace).
// Réutilise l'interpréteur Compose natif (compose.js) : mêmes refus (build, privileged, bind hors politique…).
import { DmError, MASK } from './validate.js';
import { parseCompose } from './compose.js';
import { normEnvVars, normStackName, policyOf } from './deploy-validate.js';
import { loadStack, saveStack } from './stacks-store.js';
import { manager } from './swarm.js';
import { STACK_LABEL, serviceBrief } from './swarm-services.js';

const RESTART = (r) => (r === 'no' ? { Condition: 'none' } : r.startsWith('on-failure') ? { Condition: 'on-failure', MaxAttempts: Number(r.split(':')[1] ?? 0) || undefined } : { Condition: 'any' });
const clean = (o) => JSON.parse(JSON.stringify(o)); // retire les `undefined`

/** Variables : une valeur absente ou masquée est reprise de la stack enregistrée (déchiffrée côté serveur uniquement). */
async function resolveVars(ctx, inst, stackName, list) {
  const stored = await loadStack(ctx, inst, stackName, { decrypt: true });
  const prev = new Map((stored?.env ?? []).map((e) => [e.key, e.value]));
  const env = list.map((e) => ({ ...e, value: e.value === undefined || e.value === MASK ? prev.get(e.key) : e.value }));
  return { env, stored };
}

export function planFor(composeYaml, { stackName, env, policy }) {
  const plan = parseCompose(composeYaml, { stackName, vars: Object.fromEntries(env.filter((e) => e.value !== undefined).map((e) => [e.key, e.value])), policy });
  for (const s of plan.services) {
    if (s.networkMode) throw new DmError('unsupported_feature', `${s.name}.network_mode`);
    if (s.capAdd.length) throw new DmError('capability_forbidden', `${s.name}`);
  }
  return plan;
}

/** Valide sans rien déployer : services, réseaux et volumes prévus. */
export function validate(inst, { stackName, composeYaml, envVars }) {
  const name = normStackName(stackName);
  const env = normEnvVars(envVars).map((e) => ({ ...e, value: e.value === MASK ? undefined : e.value }));
  const plan = planFor(composeYaml, { stackName: name, env, policy: policyOf(inst.config) });
  return { ok: true, project: plan.project, services: plan.services.map((s) => ({ name: `${plan.project}_${s.name}`, image: s.image, mode: s.deploy.mode, replicas: s.deploy.replicas ?? 1 })), networks: plan.networks.map((n) => n.name), volumes: plan.volumes.map((v) => v.name) };
}

export function serviceSpec(plan, s) {
  const project = plan.project;
  const name = `${project}_${s.name}`;
  const lbl = { ...s.labels, [STACK_LABEL]: project };
  const nets = s.networks.map((n) => ({ Target: n.name, Aliases: [s.name] }));
  const res = { ...(s.memoryBytes ? { MemoryBytes: s.memoryBytes } : {}), ...(s.cpus ? { NanoCPUs: Math.round(s.cpus * 1e9) } : {}) };
  const rep = Number(s.deploy.replicas ?? 1);
  if (!Number.isInteger(rep) || rep < 0 || rep > 1000) throw new DmError('invalid_replicas');
  return clean({
    Name: name, Labels: lbl,
    TaskTemplate: {
      ContainerSpec: {
        Image: s.image, Labels: lbl, Command: s.entrypoint, Args: s.command, Env: Object.entries(s.env).map(([k, v]) => `${k}=${v}`), User: s.user, Dir: s.workingDir, Hostname: s.hostname,
        Mounts: s.volumes.map((v) => ({ Type: v.type, Source: v.type === 'volume' ? (plan.volumes.find((pv) => pv.key === v.source)?.name ?? v.source) : v.source, Target: v.target, ReadOnly: v.readOnly })),
        Healthcheck: s.healthcheck, TTY: s.tty || undefined, OpenStdin: s.stdinOpen || undefined, CapabilityDrop: s.capDrop.length ? s.capDrop : undefined,
      },
      Resources: Object.keys(res).length ? { Limits: res } : undefined, RestartPolicy: RESTART(s.restart),
      Placement: s.deploy.constraints.length ? { Constraints: s.deploy.constraints } : undefined, Networks: nets.length ? nets : undefined,
    },
    Mode: s.deploy.mode === 'global' ? { Global: {} } : { Replicated: { Replicas: rep } },
    EndpointSpec: { Mode: 'vip', Ports: s.ports.map((p) => ({ Protocol: p.protocol, TargetPort: p.containerPort, PublishedPort: p.hostPort, PublishMode: 'ingress' })) },
  });
}

/** Crée/met à jour les services de la stack. Retourne { project, services:[{name,action}] }. */
export async function deploy(ctx, inst, { stackName, composeYaml, envVars }, { userId } = {}) {
  const name = normStackName(stackName);
  const { docker } = await manager(ctx, inst);
  const { env, stored } = await resolveVars(ctx, inst, name, normEnvVars(envVars));
  const yaml = composeYaml ?? stored?.composeYaml;
  const plan = planFor(yaml, { stackName: name, env, policy: policyOf(inst.config) });
  const labels = { [STACK_LABEL]: plan.project };
  const nets = await docker.listNetworks();
  for (const n of plan.networks) {
    if (n.external) { if (!nets.some((x) => x.Name === n.name)) throw new DmError('network_missing'); continue; }
    if (!nets.some((x) => x.Name === n.name)) await docker.createNetwork({ Name: n.name, Driver: 'overlay', Attachable: false, Labels: labels });
  }
  const current = await docker.listServices();
  const results = [];
  for (const s of plan.services) {
    const spec = serviceSpec(plan, s);
    const cur = current.find((c) => c.Spec?.Name === spec.Name);
    try {
      if (cur) { await docker.updateService(cur.ID, cur.Version.Index, spec); results.push({ name: spec.Name, action: 'updated', ok: true }); }
      else { await docker.createService(spec); results.push({ name: spec.Name, action: 'created', ok: true }); }
    } catch (e) { results.push({ name: spec.Name, action: cur ? 'update' : 'create', ok: false, code: e.code ?? 'error' }); }
  }
  // services de la stack qui ne sont plus dans le fichier : conservés (suppression = action explicite), signalés
  const orphans = current.filter((c) => c.Spec?.Labels?.[STACK_LABEL] === plan.project && !plan.services.some((s) => `${plan.project}_${s.name}` === c.Spec.Name)).map((c) => c.Spec.Name);
  await saveStack(ctx, inst, { stackName: name, composeYaml: yaml, env, userId });
  return { ok: results.every((r) => r.ok), project: plan.project, services: results, orphans };
}

export async function listStacks(ctx, inst) {
  const { docker } = await manager(ctx, inst);
  const by = new Map();
  for (const s of (await docker.listServices()).map(serviceBrief)) {
    if (!s.stack) continue;
    const e = by.get(s.stack) ?? { name: s.stack, services: 0, degraded: 0 };
    e.services++; if (s.degraded) e.degraded++;
    by.set(s.stack, e);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Supprime services et réseaux de la stack ; le nom de la stack doit être retapé. Les volumes ne sont jamais supprimés. */
export async function removeStack(ctx, inst, stackName, { confirm } = {}) {
  const name = normStackName(stackName);
  if (confirm !== name) throw new DmError('confirmation_required');
  const { docker } = await manager(ctx, inst);
  const svcs = (await docker.listServices()).filter((s) => s.Spec?.Labels?.[STACK_LABEL] === name);
  if (!svcs.length) throw new DmError('NOT_FOUND');
  for (const s of svcs) await docker.removeService(s.ID);
  const nets = (await docker.listNetworks()).filter((n) => n.Labels?.[STACK_LABEL] === name);
  const failed = [];
  for (const n of nets) { try { await docker.removeNetwork(n.Id); } catch { failed.push(n.Name); } } // peut échouer tant que les tâches s'arrêtent
  return { ok: true, removedServices: svcs.length, networksPending: failed };
}
