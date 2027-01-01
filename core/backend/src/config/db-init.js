// Création idempotente des collections cœur : validateurs $jsonSchema + index.
const COLLECTIONS = {
  users: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['email', 'passwordHash', 'role', 'tokenVersion', 'createdAt'],
        properties: {
          email: { bsonType: 'string' },
          passwordHash: { bsonType: 'string' },
          role: { enum: ['admin', 'operator', 'viewer'] },
          locale: { enum: ['fr', 'en'] },
          theme: { bsonType: 'string' },
          displayName: { bsonType: 'string' },
          username: { bsonType: 'string' },
          isActive: { bsonType: 'bool' },
          allowedModules: { oneOf: [{ enum: ['*'] }, { bsonType: 'array', items: { bsonType: 'string' } }] },
          groupIds: { bsonType: 'array', items: { bsonType: 'string' } },
          serviceOnly: { bsonType: 'bool' },
          tokenVersion: { bsonType: ['int', 'long', 'double'] },
        },
      },
    },
    indexes: [
      [{ email: 1 }, { unique: true }],
      [{ username: 1 }, { unique: true, partialFilterExpression: { username: { $type: 'string' } }, name: 'username_unique' }],
      // Comptes issus d'un fournisseur d'identité externe : une identité externe = une seule fiche.
      [{ authSource: 1, externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $type: 'string' } }, name: 'external_identity_unique' }],
    ],
  },
  user_groups: {
    validator: { $jsonSchema: { bsonType: 'object', required: ['id', 'name', 'nameKey'], properties: { id: { bsonType: 'string' }, name: { bsonType: 'string' }, nameKey: { bsonType: 'string' } } } },
    indexes: [[{ id: 1 }, { unique: true }], [{ nameKey: 1 }, { unique: true }]],
  },
  refresh_tokens: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['tokenHash', 'userId', 'expiresAt'],
        properties: { tokenHash: { bsonType: 'string' }, userId: { bsonType: 'string' } },
      },
    },
    indexes: [
      [{ tokenHash: 1 }, { unique: true }],
      [{ userId: 1 }, {}],
      [{ expiresAt: 1 }, { expireAfterSeconds: 0 }], // TTL : purge automatique
    ],
  },
};

COLLECTIONS.identity_providers = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['id', 'type', 'name'], properties: { id: { bsonType: 'string' }, type: { enum: ['ldap', 'oidc'] }, name: { bsonType: 'string' } } } },
  indexes: [[{ id: 1 }, { unique: true }], [{ nameKey: 1 }, { unique: true }]],
};

// Fournisseur SSO : applications, clé de signature (unique) et jetons hachés à durée limitée.
COLLECTIONS.idp_clients = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['id', 'name', 'type'], properties: { id: { bsonType: 'string' }, name: { bsonType: 'string' }, type: { enum: ['confidential', 'public', 'forward'] } } } },
  indexes: [[{ id: 1 }, { unique: true }]],
};
COLLECTIONS.idp_keys = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['kid', 'slot', 'publicJwk', 'privateKey'], properties: { kid: { bsonType: 'string' }, slot: { bsonType: 'string' } } } },
  indexes: [[{ slot: 1 }, { unique: true }]],
};
COLLECTIONS.idp_grants = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['kind', 'hash', 'family', 'expiresAt'], properties: { kind: { bsonType: 'string' }, hash: { bsonType: 'string' }, family: { bsonType: 'string' } } } },
  indexes: [[{ kind: 1, hash: 1 }, { unique: true }], [{ family: 1 }, {}], [{ clientId: 1 }, {}], [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
};

COLLECTIONS.user_trusted_devices = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['id', 'userId', 'tokenHash', 'expiresAt'], properties: { id: { bsonType: 'string' }, userId: { bsonType: 'string' }, tokenHash: { bsonType: 'string' } } } },
  indexes: [[{ tokenHash: 1 }, { unique: true }], [{ userId: 1 }, {}], [{ id: 1 }, { unique: true }], [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
};
COLLECTIONS.password_resets = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['userId', 'tokenHash', 'expiresAt'], properties: { userId: { bsonType: 'string' }, tokenHash: { bsonType: 'string' } } } },
  indexes: [[{ tokenHash: 1 }, { unique: true }], [{ userId: 1 }, {}], [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
};
COLLECTIONS.session_locks = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['sid', 'userId', 'mode', 'expiresAt'], properties: { sid: { bsonType: 'string' }, userId: { bsonType: 'string' }, mode: { enum: ['kiosk', 'screen'] } } } },
  indexes: [[{ sid: 1 }, { unique: true }], [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
};
COLLECTIONS.auth_2fa_challenges = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['jti', 'userId', 'expiresAt'], properties: { jti: { bsonType: 'string' }, userId: { bsonType: 'string' } } } },
  indexes: [[{ jti: 1 }, { unique: true }], [{ userId: 1 }, {}], [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
};

COLLECTIONS.module_definitions = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['moduleId', 'status'], properties: { moduleId: { bsonType: 'string' }, status: { enum: ['loaded', 'error', 'disabled'] } } } },
  indexes: [[{ moduleId: 1 }, { unique: true }]],
};
COLLECTIONS.module_instances = {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['moduleId', 'name', 'enabled', 'config', 'secrets', 'status'],
      properties: {
        moduleId: { bsonType: 'string' }, name: { bsonType: 'string' }, enabled: { bsonType: 'bool' },
        config: { bsonType: 'object' }, secrets: { bsonType: 'object' },
        status: { enum: ['unknown', 'ok', 'degraded', 'down'] },
      },
    },
  },
  indexes: [[{ moduleId: 1, name: 1 }, { unique: true }]],
};

COLLECTIONS.scheduled_jobs = {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['moduleId', 'instanceId', 'jobId', 'intervalMs', 'enabled'],
      properties: { moduleId: { bsonType: 'string' }, instanceId: { bsonType: 'string' }, jobId: { bsonType: 'string' }, enabled: { bsonType: 'bool' } },
    },
  },
  indexes: [[{ moduleId: 1, instanceId: 1, jobId: 1 }, { unique: true }], [{ instanceId: 1 }, {}]],
};
COLLECTIONS.system_events = {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['type', 'ts', 'severity'],
      properties: { type: { bsonType: 'string' }, severity: { enum: ['info', 'warning', 'error', 'critical'] }, ack: { bsonType: 'bool' } },
    },
  },
  indexes: [[{ moduleId: 1, instanceId: 1, ts: -1 }, {}], [{ ts: -1 }, {}]],
};

COLLECTIONS.system_settings = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['rev'], properties: { rev: { bsonType: ['int', 'long', 'double'] } } } },
  indexes: [],
};
// Appareils abonnés aux notifications push (un document par abonnement navigateur).
COLLECTIONS.push_subscriptions = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['userId', 'endpoint', 'keys'], properties: { userId: { bsonType: 'string' }, endpoint: { bsonType: 'string' }, keys: { bsonType: 'object' } } } },
  indexes: [[{ endpoint: 1 }, { unique: true }], [{ userId: 1 }, {}]],
};
COLLECTIONS.audit_logs = {
  validator: {
    $jsonSchema: {
      bsonType: 'object', required: ['ts', 'action', 'outcome'],
      properties: { action: { bsonType: 'string' }, outcome: { enum: ['success', 'failure'] } },
    },
  },
  indexes: [[{ ts: -1 }, {}], [{ action: 1, ts: -1 }, {}], [{ actorEmail: 1, ts: -1 }, {}]],
};

COLLECTIONS.system_vault_credentials = {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'label', 'type', 'encryptedPayload', 'accessControl', 'createdAt'],
      properties: {
        id: { bsonType: 'string' }, label: { bsonType: 'string' },
        type: { enum: ['username_password', 'ssh_key', 'api_token', 'snmp_v3', 'certificate', 'secure_note', 'totp'] },
        encryptedPayload: { bsonType: 'object', required: ['dek', 'data'] },
      },
    },
  },
  indexes: [[{ id: 1 }, { unique: true }]],
};
// Extension navigateur : appareils appairés (jeton haché) et codes d'appairage (5 minutes).
COLLECTIONS.system_extension_devices = {
  indexes: [[{ tokenHash: 1 }, { unique: true }], [{ userId: 1 }, {}], [{ id: 1 }, { unique: true }], [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
};
COLLECTIONS.system_extension_pairings = {
  indexes: [[{ codeHash: 1 }, { unique: true }], [{ userId: 1 }, {}], [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
};
COLLECTIONS.system_vault_audit = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['timestamp', 'action', 'outcome'], properties: { action: { bsonType: 'string' }, outcome: { enum: ['success', 'failure'] } } } },
  indexes: [[{ timestamp: -1 }, {}], [{ credentialId: 1, timestamp: -1 }, {}]],
};

COLLECTIONS.api_keys = {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['name', 'keyHash', 'prefix', 'modules', 'readOnly', 'createdAt'],
      properties: { name: { bsonType: 'string' }, keyHash: { bsonType: 'string' }, prefix: { bsonType: 'string' }, modules: { bsonType: 'array' }, readOnly: { bsonType: 'bool' } },
    },
  },
  indexes: [[{ keyHash: 1 }, { unique: true }]],
};

COLLECTIONS.system_satellites = {
  validator: { $jsonSchema: { bsonType: 'object', required: ['name', 'status', 'createdAt'], properties: { name: { bsonType: 'string' }, status: { enum: ['pending', 'online', 'offline', 'revoked'] } } } },
  indexes: [[{ name: 1 }, { unique: true }]],
};

COLLECTIONS.user_desktops = {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['userId', 'name', 'icon', 'order', 'widgets', 'rev'],
      properties: {
        userId: { bsonType: 'string' }, name: { bsonType: 'string', maxLength: 40 }, icon: { bsonType: 'string' },
        order: { bsonType: ['int', 'long', 'double'] }, widgets: { bsonType: 'array', maxItems: 60 }, rev: { bsonType: ['int', 'long', 'double'] },
      },
    },
  },
  indexes: [
    [{ userId: 1, order: 1 }, {}],
    // Garantit qu'une création concurrente du bureau initial (migration) n'en produit qu'un.
    [{ userId: 1 }, { unique: true, partialFilterExpression: { seed: true }, name: 'userId_seed_unique' }],
  ],
};

/**
 * Propriété / visibilité (`ownerId`, `visibility`) : idempotent, ne touche que les documents sans champ.
 * Existant → `shared` (aucune régression d'accès) ; le propriétaire d'une instance est son créateur connu.
 * Les bureaux restent personnels (`private`).
 */
export async function migrateOwnership(db, log = console) {
  const noVis = { visibility: { $exists: false } };
  await db.collection('module_instances').updateMany({ ...noVis }, [
    { $set: { visibility: 'shared', ownerId: { $ifNull: ['$ownerId', '$createdBy'] } } },
  ]);
  await db.collection('system_vault_credentials').updateMany({ ...noVis }, { $set: { visibility: 'shared' } });
  await db.collection('user_desktops').updateMany({ ...noVis }, { $set: { visibility: 'private' } });
  await Promise.all([
    db.collection('module_instances').createIndex({ ownerId: 1 }),
    db.collection('system_vault_credentials').createIndex({ ownerId: 1 }),
    db.collection('user_desktops').createIndex({ visibility: 1 }),
  ]);
  log.info?.('Propriété/visibilité migrées');
}

export async function initDb(db, log = console, { eventsTtlDays = 30 } = {}) {
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  for (const [name, { validator, indexes }] of Object.entries(COLLECTIONS)) {
    if (existing.has(name)) await db.command({ collMod: name, validator, validationLevel: 'moderate' });
    else await db.createCollection(name, { validator, validationLevel: 'moderate' });
    for (const [spec, opts] of indexes) await db.collection(name).createIndex(spec, opts);
  }
  await migrateOwnership(db, log);
  // TTL des événements : modifiable sans recréer l'index (createIndex échouerait si la durée change).
  const ttl = eventsTtlDays * 86400;
  const events = db.collection('system_events');
  try {
    await events.createIndex({ ts: 1 }, { name: 'ts_ttl', expireAfterSeconds: ttl });
  } catch (e) {
    if (![85, 86].includes(e.code)) throw e;
    await db.command({ collMod: 'system_events', index: { name: 'ts_ttl', expireAfterSeconds: ttl } });
  }
  log.info?.('Collections cœur initialisées');
}
