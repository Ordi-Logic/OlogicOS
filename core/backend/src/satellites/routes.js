import { SatelliteError, toPublic } from './service.js';
import { satelliteNodesOf } from '../cluster/placement.js';
import { DeployError } from './deploy.js';

const INSTALL_URL = 'https://raw.githubusercontent.com/Ordi-Logic/OlogicOS/main/scripts/install.sh';
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Commandes de déploiement d'un satellite (le jeton d'enrôlement n'y figure que s'il vient d'être émis). */
export function deployCommands({ masterUrl, name, enrollToken, version, fingerprint = null, secondary = false }) {
  const ver = version ? ` --version ${shq(version)}` : '';
  const pin = fingerprint ? ` --master-fingerprint ${shq(fingerprint)}` : '';
  const args = `--role ${secondary ? 'secondary' : 'satellite'} --master-url ${shq(masterUrl)}${pin} --enroll-token ${shq(enrollToken)} --satellite-name ${shq(name)}${ver} -y`;
  const script = `curl -fsSLO ${INSTALL_URL}\nsudo bash install.sh --mode systemd ${args}`;
  const docker = `curl -fsSLO ${INSTALL_URL}\nsudo bash install.sh --mode docker ${args}`;
  const compose = `OLOGICOS_MASTER_URL=${shq(masterUrl)}${fingerprint ? ` OLOGICOS_MASTER_FINGERPRINT=${shq(fingerprint)}` : ''} OLOGICOS_ENROLL_TOKEN=${shq(enrollToken)} docker compose -f docker-compose.satellite.yml${secondary ? ' -f docker-compose.secondary.yml' : ''} up -d --build`;
  return { script, docker, compose };
}

const validMasterUrl = (u) => { try { const p = new URL(u); return p.protocol === 'https:' && !p.username && !p.password; } catch { return false; } };

/** Routes d'administration des satellites (admin, auditées, jamais de jeton dans l'audit ni en relecture). */
export async function satelliteRoutes(app, { service, hub, license, version, listInstances = async () => [], detachInstances = null, masters = null, deployer = null, masterUpdate = null, channel = () => ({ port: 0, fingerprint: null, publicHost: '' }) }) {
  const admin = { preHandler: app.requireRole('admin') };
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  // Garde enterprise (même contrat que app.requireFeature, sans dépendre de l'encapsulation Fastify).
  const feature = async (_req, reply) => {
    if (license.hasFeature('satellites')) return;
    return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature: 'satellites', edition: license.getStatus().edition });
  };
  /** URL du canal satellite (port dédié, TLS) et empreinte à épingler. `masterUrl` explicite (proxy, autre nom) : empreinte jointe sauf `pin: false` (certificat d'une CA publique). */
  const target = (req) => {
    const ch = channel();
    const q = req.body?.masterUrl ?? req.query?.masterUrl;
    if (q !== undefined && q !== '') {
      if (!validMasterUrl(q)) throw new SatelliteError('INVALID_MASTER_URL');
      const pin = (req.body?.pin ?? req.query?.pin) !== false && (req.query?.pin) !== 'false';
      return { masterUrl: String(q).replace(/\/+$/, ''), fingerprint: pin ? ch.fingerprint : null };
    }
    const host = ch.publicHost || req.raw?.relay?.via || String(req.headers.host ?? 'localhost').replace(/:\d+$/, '');
    return { masterUrl: `https://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${ch.port}`, fingerprint: ch.fingerprint };
  };
  const wrap = (fn) => async (req, reply) => {
    try { return await fn(req, reply); } catch (e) {
      if (e instanceof SatelliteError) return reply.code(e.statusCode).send({ error: e.code, message: e.code });
      throw e;
    }
  };
  const view = (s) => toPublic(s, { online: hub.isOnline(s._id), masterVersion: version });
  const idParam = { params: { type: 'object', properties: { id: { type: 'string', maxLength: 64 } } } };
  const urlBody = { type: 'object', additionalProperties: false, properties: { masterUrl: { type: 'string', maxLength: 300 }, pin: { type: 'boolean' } } };

  app.get('/api/system/satellites', admin, async () => ({
    available: license.hasFeature('satellites'),
    channel: { port: channel().port, fingerprint: channel().fingerprint }, // publics : l'empreinte d'un certificat n'est pas un secret
    items: (await service.list()).map(view),
  }));

  app.post('/api/system/satellites', {
    preHandler: [app.requireRole('admin'), feature],
    schema: { body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 60 }, siteLabel: { type: 'string', maxLength: 80 }, masterUrl: { type: 'string', maxLength: 300 }, pin: { type: 'boolean' }, secondary: { type: 'boolean' } } } }, // `secondary` : commandes d'une machine prête à devenir maître secondaire
  }, wrap(async (req, reply) => {
    const { masterUrl, fingerprint } = target(req);
    const { satellite, enrollToken } = await service.create(req.body);
    audit(req, 'satellite.create', { target: { type: 'satellite', id: String(satellite._id) }, meta: { name: satellite.name } });
    return reply.code(201).send({ satellite: view(satellite), enrollToken, deploy: deployCommands({ masterUrl, name: satellite.name, enrollToken, version, fingerprint, secondary: req.body.secondary === true }) });
  }));

  // Déploiement poussé : cibles = hôtes Linux (SSH fédéré) et hôtes Docker déjà déclarés (sans secret).
  app.get('/api/system/satellites/deploy-targets', admin, async () => ({ items: deployer ? await deployer.targets() : [] }));

  app.post('/api/system/satellites/deploy', {
    preHandler: [app.requireRole('admin'), feature],
    schema: { body: { type: 'object', required: ['name', 'target', 'confirm'], additionalProperties: false, properties: {
      name: { type: 'string', maxLength: 60 }, siteLabel: { type: 'string', maxLength: 80 }, masterUrl: { type: 'string', maxLength: 300 }, pin: { type: 'boolean' },
      mode: { enum: ['systemd', 'pm2', 'docker'] }, secondary: { type: 'boolean' }, confirm: { const: true },
      target: { type: 'object', required: ['kind', 'instanceId'], additionalProperties: false, properties: { kind: { enum: ['ssh', 'docker'] }, instanceId: { type: 'string', maxLength: 64 } } },
    } } },
  }, wrap(async (req, reply) => {
    if (!deployer) throw new SatelliteError('DEPLOY_UNAVAILABLE', 503);
    const { masterUrl, fingerprint } = target(req);
    try {
      const r = await deployer.start({ ...req.body, masterUrl, fingerprint });
      audit(req, 'satellite.deploy', { target: { type: 'satellite', id: String(r.satellite._id) }, meta: { name: r.satellite.name, kind: req.body.target.kind, instanceId: req.body.target.instanceId, ...(req.body.secondary ? { secondary: true } : {}) } });
      return reply.code(202).send({ satellite: view(r.satellite), deploymentId: r.deploymentId });
    } catch (e) {
      if (e instanceof DeployError) return reply.code(e.statusCode).send({ error: e.code, message: e.code });
      throw e;
    }
  }));

  // Conversion sur place d'un satellite ordinaire en satellite capable d'être maître secondaire (SSH), ou commande à lancer soi-même.
  const portSchema = { type: 'integer', minimum: 1, maximum: 65535 };
  const clusterFeature = async (_req, reply) => {
    if (license.hasFeature('cluster')) return;
    return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature: 'cluster', edition: license.getStatus().edition });
  };
  const convertGuards = [app.requireRole('admin'), feature, clusterFeature];
  const convertWrap = (fn) => wrap(async (req, reply) => {
    if (!deployer) throw new SatelliteError('DEPLOY_UNAVAILABLE', 503);
    try { return await fn(req, reply); } catch (e) {
      if (!(e instanceof DeployError)) throw e;
      if (req.method === 'POST') audit(req, 'satellite.convert', { target: { type: 'satellite', id: req.params.id }, outcome: 'failure', meta: { reason: e.code } });
      return reply.code(e.statusCode).send({ error: e.code, message: e.code });
    }
  });
  app.get('/api/system/satellites/:id/convert-command', { preHandler: convertGuards, schema: { ...idParam, querystring: { type: 'object', additionalProperties: false, properties: { port: portSchema } } } },
    convertWrap((req) => deployer.convertCommand(req.params.id, { port: req.query.port })));
  app.post('/api/system/satellites/:id/convert', {
    preHandler: convertGuards,
    schema: { ...idParam, body: { type: 'object', required: ['target', 'confirm'], additionalProperties: false, properties: { port: portSchema, confirm: { const: true },
      target: { type: 'object', required: ['kind', 'instanceId'], additionalProperties: false, properties: { kind: { const: 'ssh' }, instanceId: { type: 'string', maxLength: 64 } } } } } },
  }, convertWrap(async (req, reply) => {
    const r = await deployer.convert({ satelliteId: req.params.id, target: req.body.target, port: req.body.port });
    audit(req, 'satellite.convert', { target: { type: 'satellite', id: req.params.id }, meta: { instanceId: req.body.target.instanceId } });
    return reply.code(202).send(r);
  }));

  // Nouveau jeton d'enrôlement (ré-enrôlement ou jeton perdu) : renvoyé une seule fois avec les commandes.
  app.post('/api/system/satellites/:id/enroll-token', { preHandler: [app.requireRole('admin'), feature], schema: { ...idParam, body: urlBody } }, wrap(async (req) => {
    const { masterUrl, fingerprint } = target(req);
    const s = await service.get(req.params.id);
    if (!s) throw new SatelliteError('NOT_FOUND', 404);
    const enrollToken = await service.issueEnrollToken(req.params.id);
    audit(req, 'satellite.enroll_token', { target: { type: 'satellite', id: req.params.id } });
    return { enrollToken, deploy: deployCommands({ masterUrl, name: s.name, enrollToken, version, fingerprint, secondary: s.masterCapable === true }) };
  }));

  // Mise à jour pilotée : le satellite passe à la version du maître (release officielle, SHA-256, retour arrière si la reconnexion échoue).
  app.post('/api/system/satellites/:id/update', { preHandler: [app.requireRole('admin'), feature], schema: idParam }, wrap(async (req, reply) => {
    const s = await service.get(req.params.id);
    if (!s || s.status === 'revoked') throw new SatelliteError('NOT_FOUND', 404);
    if (!version || !/^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new SatelliteError('MASTER_VERSION_UNKNOWN', 409);
    if (s.version === version) throw new SatelliteError('ALREADY_UP_TO_DATE', 409);
    try {
      let r;
      try { r = await hub.selfUpdate(req.params.id, `v${version}`); }
      catch (e) {
        if (e?.code !== 'MANUAL_REQUIRED' || !masterUpdate) throw e;
        r = await masterUpdate.start(req.params.id, `v${version}`); // repli : le maître remplace le conteneur Docker
      }
      audit(req, 'satellite.update', { target: { type: 'satellite', id: req.params.id }, meta: { to: String(version), from: s.version ?? null } });
      return reply.code(202).send({ accepted: true, tag: r.tag ?? `v${version}` });
    } catch (e) {
      audit(req, 'satellite.update', { target: { type: 'satellite', id: req.params.id }, outcome: 'failure', meta: { reason: String(e.code ?? 'ERROR').slice(0, 40) } });
      const code = String(e.code ?? 'UPDATE_FAILED').slice(0, 40);
      const status = code === 'SATELLITE_OFFLINE' ? 503 : ['UPDATE_IN_PROGRESS', 'MANUAL_REQUIRED', 'DISABLED', 'NOT_FOUND', 'TAG_INVALID'].includes(code) ? 409 : code === 'SATELLITE_TIMEOUT' ? 504 : 502;
      return reply.code(status).send({ error: code, message: code });
    }
  }));

  // Lien satellite → hôte Docker déclaré (instance `federation.docker`) : permet la mise à jour pilotée par le maître. `dockerHostId: null` retire le lien.
  app.put('/api/system/satellites/:id/docker-host', {
    preHandler: [app.requireRole('admin'), feature],
    schema: { ...idParam, body: { type: 'object', required: ['dockerHostId'], additionalProperties: false, properties: { dockerHostId: { type: ['string', 'null'], maxLength: 64 } } } },
  }, wrap(async (req) => {
    const s = await service.get(req.params.id);
    if (!s || s.status === 'revoked') throw new SatelliteError('NOT_FOUND', 404);
    const hostId = req.body.dockerHostId;
    if (hostId !== null && !(await deployer?.targets?.() ?? []).some((t) => t.kind === 'docker' && t.instanceId === hostId)) throw new SatelliteError('INVALID_DOCKER_HOST');
    const row = await service.touch(req.params.id, { dockerHostId: hostId });
    audit(req, 'satellite.docker_host', { target: { type: 'satellite', id: req.params.id }, meta: { linked: hostId !== null } });
    return view(row);
  }));

  app.post('/api/system/satellites/:id/revoke', { ...admin, schema: idParam }, wrap(async (req) => {
    await masters?.remove(req.params.id); // refusé s'il est le maître actif ; efface les secrets partagés s'il est en ligne
    const s = await service.revoke(req.params.id);
    hub.disconnect(req.params.id);
    audit(req, 'satellite.revoke', { target: { type: 'satellite', id: req.params.id }, meta: { name: s.name } });
    return view(s);
  }));

  // `?detach=true` : les instances rattachées reviennent sur le maître (ou perdent ce nœud) au lieu de bloquer la suppression.
  app.delete('/api/system/satellites/:id', { ...admin, schema: { ...idParam, querystring: { type: 'object', properties: { detach: { type: 'boolean' } } } } }, wrap(async (req, reply) => {
    const used = (await listInstances()).filter((i) => i.satelliteId === req.params.id || satelliteNodesOf(i).includes(req.params.id));
    let detached = 0;
    if (used.length) {
      if (!req.query?.detach || !detachInstances) throw Object.assign(new SatelliteError('SATELLITE_IN_USE', 409), { count: used.length });
      detached = await detachInstances(req.params.id);
    }
    await masters?.remove(req.params.id);
    await service.remove(req.params.id);
    hub.disconnect(req.params.id);
    audit(req, 'satellite.delete', { target: { type: 'satellite', id: req.params.id }, meta: detached ? { detachedInstances: detached } : undefined });
    return reply.code(204).send();
  }));
}
