// Services Swarm : liste, création, scale, mise à jour d'image, redémarrage, rollback, suppression, tâches, logs.
import { DmError, envList } from './validate.js';
import { checkMount, policyOf } from './deploy-validate.js';
import { manager } from './swarm.js';
import { constraints, envs, imageName, imageRef, labels, limits, ref, replicas, swarmName, swarmPorts } from './swarm-validate.js';

export const STACK_LABEL = 'com.docker.stack.namespace';

export const serviceBrief = (s) => {
  const mode = s.Spec?.Mode?.Global ? 'global' : 'replicated';
  const desired = s.ServiceStatus?.DesiredTasks ?? (mode === 'replicated' ? s.Spec?.Mode?.Replicated?.Replicas ?? 0 : null);
  const running = s.ServiceStatus?.RunningTasks ?? null;
  return {
    id: s.ID, name: s.Spec?.Name, stack: s.Spec?.Labels?.[STACK_LABEL] ?? null, image: imageName(s.Spec?.TaskTemplate?.ContainerSpec?.Image), mode,
    replicas: mode === 'replicated' ? s.Spec?.Mode?.Replicated?.Replicas ?? 0 : null, desired, running,
    degraded: desired !== null && running !== null && running < desired,
    ports: (s.Endpoint?.Ports ?? []).map((p) => ({ published: p.PublishedPort ?? null, target: p.TargetPort, protocol: p.Protocol, mode: p.PublishMode })),
    updatedAt: s.UpdatedAt ?? null, updateState: s.UpdateStatus?.State ?? null, rollbackable: !!s.PreviousSpec,
  };
};

export const taskBrief = (t) => ({
  id: t.ID, serviceId: t.ServiceID, nodeId: t.NodeID ?? null, slot: t.Slot ?? null, state: t.Status?.State ?? null, desired: t.DesiredState ?? null,
  message: String(t.Status?.Message ?? '').slice(0, 200), error: String(t.Status?.Err ?? '').slice(0, 300) || null, image: imageName(t.Spec?.ContainerSpec?.Image), updatedAt: t.UpdatedAt ?? null,
});

export async function listServices(ctx, inst) {
  const { docker } = await manager(ctx, inst);
  return (await docker.listServices()).map(serviceBrief).sort((a, b) => a.name.localeCompare(b.name));
}

/** Détail : variables d'environnement masquées (même règle que les conteneurs : valeurs sensibles = ********). */
export async function inspectService(ctx, inst, id) {
  ref(id);
  const { docker } = await manager(ctx, inst);
  const s = await docker.inspectService(id);
  const c = s.Spec?.TaskTemplate?.ContainerSpec ?? {};
  return {
    ...serviceBrief(s), labels: s.Spec?.Labels ?? {}, env: envList(c.Env ?? [], false),
    constraints: s.Spec?.TaskTemplate?.Placement?.Constraints ?? [], networks: (s.Spec?.TaskTemplate?.Networks ?? []).map((n) => n.Target),
    mounts: (c.Mounts ?? []).map((m) => ({ type: m.Type, source: m.Source ?? null, target: m.Target, readOnly: m.ReadOnly === true })),
    secrets: (c.Secrets ?? []).map((x) => ({ name: x.SecretName, target: x.File?.Name ?? null })),
    limits: { memoryMb: s.Spec?.TaskTemplate?.Resources?.Limits?.MemoryBytes ? Math.round(s.Spec.TaskTemplate.Resources.Limits.MemoryBytes / 1048576) : null, cpu: s.Spec?.TaskTemplate?.Resources?.Limits?.NanoCPUs ? s.Spec.TaskTemplate.Resources.Limits.NanoCPUs / 1e9 : null },
  };
}

export async function tasks(ctx, inst, serviceId) {
  ref(serviceId);
  const { docker } = await manager(ctx, inst);
  return (await docker.listTasks({ service: serviceId })).map(taskBrief).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 200);
}

export async function logs(ctx, inst, serviceId, { tail = 200 } = {}) {
  ref(serviceId);
  const { docker } = await manager(ctx, inst);
  return docker.serviceLogs(serviceId, { tail, timestamps: true });
}

/** Spec d'API Engine depuis une saisie validée (création). Volumes nommés seulement ; bind soumis à la politique d'instance. */
export async function buildSpec(docker, inst, b = {}) {
  const name = swarmName(b.name);
  const image = imageRef(b.image);
  const mode = b.mode === 'global' ? 'global' : 'replicated';
  const policy = policyOf(inst.config);
  const mounts = (Array.isArray(b.mounts) ? b.mounts : []).slice(0, 50).map((m) => {
    const { type, source } = checkMount({ source: m?.source, target: m?.target }, policy);
    return { Type: type, Source: source, Target: m.target, ReadOnly: m.readOnly === true };
  });
  const netNames = (Array.isArray(b.networks) ? b.networks : []).slice(0, 20).map(swarmName);
  const secretNames = (Array.isArray(b.secrets) ? b.secrets : []).slice(0, 20);
  let secrets;
  if (secretNames.length) {
    const all = await docker.listSecrets();
    secrets = secretNames.map((s) => {
      const nm = swarmName(s?.name); const f = all.find((x) => x.Spec?.Name === nm);
      if (!f) throw new DmError('NOT_FOUND');
      const file = String(s.target ?? nm);
      if (!/^[A-Za-z0-9_.-]{1,128}$/.test(file)) throw new DmError('invalid_input');
      return { SecretID: f.ID, SecretName: nm, File: { Name: file, UID: '0', GID: '0', Mode: 0o444 } };
    });
  }
  const res = limits({ memoryMb: b.memoryLimitMb, cpu: b.cpuLimit });
  return {
    Name: name, Labels: labels(b.labels ?? {}),
    TaskTemplate: {
      ContainerSpec: { Image: image, Env: envs(b.env), Mounts: mounts.length ? mounts : undefined, Secrets: secrets },
      Resources: Object.keys(res).length ? { Limits: res } : undefined,
      Placement: { Constraints: constraints(b.constraints ?? []) },
      Networks: netNames.length ? netNames.map((Target) => ({ Target })) : undefined,
      RestartPolicy: { Condition: 'any' },
    },
    Mode: mode === 'global' ? { Global: {} } : { Replicated: { Replicas: replicas(b.replicas ?? 1) } },
    EndpointSpec: { Mode: 'vip', Ports: swarmPorts(b.ports ?? []) },
  };
}

export async function createService(ctx, inst, body) {
  const { docker } = await manager(ctx, inst);
  const spec = await buildSpec(docker, inst, body);
  if ((await docker.listServices()).some((s) => s.Spec?.Name === spec.Name)) throw new DmError('CONFLICT');
  const r = await docker.createService(spec);
  return { ok: true, id: r.id, name: spec.Name, warnings: (r.warnings ?? []).slice(0, 5).map((w) => String(w).slice(0, 200)) };
}

/** Lit la spec courante + version, applique `mutate`, met à jour. */
async function update(docker, id, mutate, opts) {
  const cur = await docker.inspectService(ref(id));
  const spec = structuredClone(cur.Spec);
  mutate(spec, cur);
  await docker.updateService(cur.ID, cur.Version.Index, spec, opts);
  return cur;
}

export async function scale(ctx, inst, id, n) {
  const count = replicas(n);
  const { docker } = await manager(ctx, inst);
  const cur = await update(docker, id, (spec) => { if (!spec.Mode?.Replicated) throw new DmError('invalid_input'); spec.Mode.Replicated.Replicas = count; });
  return { ok: true, name: cur.Spec.Name, replicas: count };
}

export async function updateImage(ctx, inst, id, image) {
  imageRef(image);
  const { docker } = await manager(ctx, inst);
  const cur = await update(docker, id, (spec) => { spec.TaskTemplate.ContainerSpec.Image = image; spec.TaskTemplate.ForceUpdate = (spec.TaskTemplate.ForceUpdate ?? 0) + 1; });
  return { ok: true, name: cur.Spec.Name, image };
}

/** Redémarrage progressif (ForceUpdate). */
export async function restart(ctx, inst, id) {
  const { docker } = await manager(ctx, inst);
  const cur = await update(docker, id, (spec) => { spec.TaskTemplate.ForceUpdate = (spec.TaskTemplate.ForceUpdate ?? 0) + 1; });
  return { ok: true, name: cur.Spec.Name };
}

export async function rollback(ctx, inst, id) {
  const { docker } = await manager(ctx, inst);
  const cur = await docker.inspectService(ref(id));
  if (!cur.PreviousSpec) throw new DmError('no_previous_spec');
  await docker.updateService(cur.ID, cur.Version.Index, cur.Spec, { rollback: true });
  return { ok: true, name: cur.Spec.Name };
}

/** Suppression : le nom exact du service doit être retapé. */
export async function removeService(ctx, inst, id, { confirm } = {}) {
  const { docker } = await manager(ctx, inst);
  const cur = await docker.inspectService(ref(id));
  if (confirm !== cur.Spec?.Name) throw new DmError('confirmation_required');
  await docker.removeService(cur.ID);
  return { ok: true, name: cur.Spec.Name };
}

