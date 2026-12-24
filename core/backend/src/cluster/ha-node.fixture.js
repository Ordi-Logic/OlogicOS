// Processus d'un nœud pour master-ha.test.js : mêmes lanceurs qu'en production, avec une clé publique de licence de test.
import { overridePublicKeyForTests } from '../licensing/publicKey.js';
import { launch } from '../bootstrap/launcher.js';
import { buildServer, buildSetupServer, buildStandbyServer } from '../server.js';
import { createNode } from './create-node.js';

if (process.env.HA_LICENSE_PUB) overridePublicKeyForTests(process.env.HA_LICENSE_PUB);
const nodeTimings = JSON.parse(process.env.HA_TIMINGS ?? '{}');
const deps = { buildServer, buildSetupServer, buildStandbyServer, log: console };
if (process.env.OLOGICOS_ROLE === 'secondary') await (await import('../satellite/secondary.js')).launchSecondary({ ...deps, launch, nodeTimings });
else if (process.env.OLOGICOS_ROLE === 'satellite') await (await import('../satellite/runtime.js')).launchSatellite({ log: console });
else await launch({ ...deps, createNode: (o) => createNode({ ...o, timings: nodeTimings }) });
