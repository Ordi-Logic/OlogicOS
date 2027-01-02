import { hostedBy } from '../satellites/hosting.js';
import Ajv from 'ajv';
import { canAccessModule } from './auth.js';
import { canSee } from '../auth/ownership.js';
import { randomBytes } from 'node:crypto';
import { isSecretField } from '../instances/validate.js';
import { targetKeyOf } from '../events/limiter.js';
import { portsOf } from '../module-loader/instances-index.js';
import { auditRow } from '../vault/audit.js';
import { slotsOf } from '../vault/slots.js';

// Secrets générés côté serveur : jeton opaque `secretref:<id>` substitué APRÈS approbation, la valeur n'est jamais montrée au LLM.
const SECRET_REF = /^secretref:([A-Za-z0-9_-]{16,40})$/;
const SECRET_TTL_MS = 60 * 60_000;
const SECRET_MAX = 200;
const SECRET_PER_OWNER = 20;

export const MAX_RESULT_CHARS = 1_000_000;

const coreTool = (name, description, properties, required = [], { readOnly = true, destructive = false } = {}) => ({
  name, description, readOnly, destructive,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly && destructive, idempotentHint: readOnly, openWorldHint: !readOnly },
});

export const CORE_TOOLS = [
  coreTool('ologicos_list_modules', 'Liste les modules installés, leur état et leurs outils.', {}),
  coreTool('ologicos_list_instances', 'Liste les instances configurées (id, module, nom, état). Filtrable par module.', { moduleId: { type: 'string' } }),
  coreTool('ologicos_get_instance_status', 'État détaillé d\'une instance : statut, jobs planifiés et derniers événements.', { instanceId: { type: 'string', description: 'id, nom exact ou hostname (voir ologicos_list_instances) ; ne jamais inventer' } }, ['instanceId']),
  coreTool('core_get_scheduler_health', 'Santé du planificateur : file d\'attente, durée moyenne par module/instance, instances en circuit breaker (backoff), connexions actives des pools REST/SSH/SNMP. Sert à identifier quel module ralentit le système.', {}),
  coreTool('core_get_performance', 'Performance du moteur : lag de la boucle d\'événements, mémoire heap/RSS, CPU, workers du planificateur, file, circuit breakers, limites par protocole. Admin / clé à accès complet.', {}),
  coreTool('ologicos_get_recent_events', 'Derniers événements du journal (alertes, pannes, récupérations).', {
    moduleId: { type: 'string' }, instanceId: { type: 'string' },
    severity: { type: 'string', description: 'liste séparée par des virgules : warning,error,critical' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
  }),
  coreTool('core_list_integrations', 'Liste les connecteurs configurés et actifs (notification, email, stockage) : id, nom, driver, catégorie, défaut. Aucune configuration ni secret.', {
    category: { type: 'string', enum: ['notification', 'email', 'storage'] },
  }),
  coreTool('core_send_notification', 'Envoie une notification (ou un courriel si l\'instance est de catégorie email) via un connecteur configuré. `instanceId` omis = connecteur de notification par défaut. Action sortante : validation humaine requise.', {
    instanceId: { type: 'string', maxLength: 100 }, title: { type: 'string', minLength: 1, maxLength: 200 }, message: { type: 'string', maxLength: 4000 },
    severity: { type: 'string', enum: ['info', 'warning', 'critical'], default: 'info' },
    to: { type: 'string', maxLength: 500, description: 'Destinataires (courriel uniquement), séparés par des virgules ; défaut = destinataires par défaut de l\'instance' },
  }, ['title', 'message'], { readOnly: false, destructive: true }),
  coreTool('core_storage_list_files', 'Liste les fichiers archivés (rapports, exports) d\'une instance de stockage (200 max) : chemin, taille, date. `instanceId` omis = stockage par défaut.', {
    instanceId: { type: 'string', maxLength: 100 }, prefix: { type: 'string', maxLength: 300 },
  }),
  coreTool('vault_list_references', 'Références publiques des identifiants du coffre-fort OlogicOS : id, label, type, dossier, aperçu du nom d\'utilisateur, nombre d\'instances liées, date d\'expiration. Aucun mot de passe, jeton ni clé privée. Sert à retrouver l\'id à passer dans `vaultBindings` de core_create_instance.', {}),
  coreTool('core_get_license', 'Édition OlogicOS active (community/pro/enterprise), titulaire, état (active/grace_period/expired), jours restants, utilisation des instances et fonctionnalités débloquées. Lecture seule : ne révèle jamais la clé.', {}),
  coreTool('core_list_satellite_deploy_targets', 'Hôtes sur lesquels un satellite OlogicOS peut être déployé depuis la console : machines Linux joignables en SSH et hôtes Docker déjà déclarés (kind, instanceId, nom, hôte). Aucun secret. Admin.', {}),
  coreTool('core_deploy_satellite', 'Installe un satellite OlogicOS (agent distant Enterprise) sur un hôte Linux (SSH) ou Docker déjà déclaré, puis suit son enrôlement. Crée le satellite, exécute l\'installation à distance sur la machine cible (action sur la production : validation humaine obligatoire). Le résultat est asynchrone : suivre l\'état dans la console (Paramètres système → Satellites).', {
    name: { type: 'string', minLength: 1, maxLength: 60 }, kind: { type: 'string', enum: ['ssh', 'docker'] }, targetInstanceId: { type: 'string', minLength: 1, maxLength: 64, description: 'instanceId renvoyé par core_list_satellite_deploy_targets' },
    mode: { type: 'string', enum: ['systemd', 'pm2', 'docker'], description: 'SSH seulement (défaut systemd)' }, siteLabel: { type: 'string', maxLength: 80 },
  }, ['name', 'kind', 'targetInstanceId'], { readOnly: false, destructive: true }),
  coreTool('core_check_system_updates', 'Vérifie (ou retourne l\'état mis en cache) les mises à jour d\'OlogicOS sur GitHub Releases : version actuelle, dernière release éligible, type (patch/minor/major) et résumé des nouveautés.', {
    refresh: { type: 'boolean', default: false, description: 'true = interroge GitHub maintenant' },
  }),
  coreTool('core_trigger_system_update', 'Déclenche la mise à jour d\'OlogicOS vers la dernière release (ou `targetTag`) : sauvegarde, build en staging, bascule puis REDÉMARRAGE du service avec repli automatique si /api/health échoue. Action critique : validation humaine obligatoire.', {
    targetTag: { type: 'string', maxLength: 60, description: 'Tag de la release (ex. v0.3.0) ; omis = dernière release éligible' },
  }, [], { readOnly: false, destructive: true }),
  coreTool('core_get_cluster_status', 'État du cluster : instances placées sur plusieurs nœuds (mode failover ou replicated), nœud actif, état en ligne de chaque nœud (maître = « master », satellites par identifiant) et dernier résultat par nœud. Lecture seule, aucun secret. Admin.', {}),
  coreTool('core_list_masters', 'Maîtres OlogicOS : principal et maîtres secondaires (satellites prêts à prendre le relais), lequel est actif, priorité, état en ligne, aptitude à prendre le relais et raisons éventuelles. Lecture seule, aucun secret. Admin.', {}),
  coreTool('core_promote_master', 'Transfère le rôle de maître actif à un autre maître prêt (ou le rend au principal). La console, les API et la planification sont coupées quelques secondes pour toute l\'installation : validation humaine obligatoire.', {
    masterId: { type: 'string', minLength: 1, maxLength: 64, description: 'id renvoyé par core_list_masters' },
  }, ['masterId'], { readOnly: false, destructive: true }),
  coreTool('core_set_instance_placement', 'Place une instance sur un ou plusieurs nœuds (maître = « master », satellites par identifiant). mode « single » : un seul nœud ; « failover » : un nœud actif, basculement automatique vers le suivant (ordre = priorité) après `graceSeconds` hors ligne ; « replicated » : exécutée sur tous les nœuds (répartition de charge externe). Le module doit déclarer le mode (satellite.placement) et la licence Enterprise est requise. Déplace une charge de production : validation humaine obligatoire.', {
    instanceId: { type: 'string', minLength: 1, maxLength: 100 },
    mode: { type: 'string', enum: ['single', 'failover', 'replicated'] },
    nodes: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 64 }, description: '« master » ou identifiants de satellites, par ordre de priorité' },
    failback: { type: 'boolean', description: 'failover : revenir au nœud prioritaire dès qu\'il est stable' },
    graceSeconds: { type: 'integer', minimum: 5, maximum: 3600, description: 'Délai hors ligne avant bascule (défaut 30)' },
  }, ['instanceId', 'mode', 'nodes'], { readOnly: false, destructive: true }),
  coreTool('core_list_instance_alerts', 'Liste les règles d\'alerte d\'une instance : eventKey, libellé, activation, répétitions avant incident, cooldown, sévérité, seuil effectif (défauts du module + surcharges). Sert à découvrir les eventKey avant core_configure_instance_alerts.', {
    instanceId: { type: 'string', minLength: 1, maxLength: 100 },
  }, ['instanceId']),
  coreTool('core_configure_instance_alerts', 'Ajuste la politique d\'une alerte d\'une instance (anti-battement) : activation, nombre de détections consécutives avant incident (1–20), cooldown, sévérité, seuil personnalisé. `null` = retour à la valeur par défaut du module. Modifie le comportement des alertes : validation humaine requise.', {
    instanceId: { type: 'string', minLength: 1, maxLength: 100 },
    moduleId: { type: 'string', maxLength: 64, description: 'Optionnel : refusé si l\'instance n\'appartient pas à ce module' },
    eventKey: { type: 'string', minLength: 1, maxLength: 100, description: 'Voir core_list_instance_alerts' },
    enabled: { type: ['boolean', 'null'] },
    consecutiveCount: { type: ['integer', 'null'], minimum: 1, maximum: 20 },
    cooldownMinutes: { type: ['integer', 'null'], minimum: 0, maximum: 1440 },
    severityOverride: { type: ['string', 'null'], enum: ['default', 'info', 'warning', 'critical', null] },
    thresholdOverride: { type: ['number', 'null'] },
  }, ['instanceId', 'eventKey'], { readOnly: false, destructive: true }),
  coreTool('core_generate_secret', 'Génère un mot de passe aléatoire côté serveur et renvoie un JETON opaque `secretref:<id>` (la valeur n\'est jamais révélée). Placez ce jeton tel quel comme valeur d\'un champ secret (variable d\'environnement isSecret d\'un conteneur, champ mot de passe de core_create_instance) : le serveur le remplace par la vraie valeur à l\'exécution. Valable 1 h, réutilisable pour plusieurs appels. Aucun effet persistant (simple jeton en mémoire) : pas de validation humaine.', {
    length: { type: 'integer', minimum: 16, maximum: 64, default: 24 },
  }, []),
  coreTool('core_get_module_provisioning', 'Plan pour brancher un service déployé en conteneur de test sur son module OlogicOS (ex. « mariadb » → module de base MySQL/MariaDB) : module, image conseillée, port du conteneur, variables d\'environnement (le placeholder {secret} se remplace par un jeton core_generate_secret), configuration d\'instance à créer ({host} = hôte Docker, {port} = port publié, {secret}, {name}) et outil de santé. `keyword` = mot-clé libre (mariadb, postgres…). Lecture seule.', {
    keyword: { type: 'string', minLength: 1, maxLength: 60 },
  }, ['keyword']),
  coreTool('core_list_recipes', 'Recettes (playbooks multi-étapes) déclarées par les modules chargés et accessibles : id `<module>.<recette>`, module, catégorie, description, déclencheurs, outils et étapes. Sans `moduleId`, renvoie la liste complète ; lecture seule.', {
    moduleId: { type: 'string', minLength: 1, maxLength: 64 },
  }, []),
  coreTool('core_get_module_schema', 'Schéma de configuration d\'instance d\'un module (clé, type, requis, défaut, options, secret) et indicateur instance unique. Aucun secret ni valeur d\'instance. À appeler avant core_create_instance.', {
    moduleId: { type: 'string', minLength: 1, maxLength: 64 },
  }, ['moduleId']),
  coreTool('core_create_instance', 'Crée une instance d\'un module. Les champs de type secret (mots de passe, jetons) n\'acceptent QUE un jeton `secretref:` obtenu via core_generate_secret (jamais une valeur en clair). Si tous les secrets requis sont fournis par jeton, l\'instance est créée activée ; sinon c\'est un brouillon DÉSACTIVÉ que l\'administrateur complète dans l\'interface du module. Valide la config contre le manifeste et le quota de licence ; `config` n\'utilise QUE les clés de core_get_module_schema (aucune autre propriété n\'est acceptée au premier niveau : seulement moduleId, name, config, tags, vaultBindings). `vaultBindings` attache des identifiants du coffre-fort par leur id (voir vault_list_references et `credentialSlots` de core_get_module_schema) ; si la cible ne fait pas partie des cibles autorisées de l\'identifiant, l\'instance est créée en brouillon désactivé. Validation humaine requise.', {
    moduleId: { type: 'string', minLength: 1, maxLength: 64 }, name: { type: 'string', minLength: 1, maxLength: 100 },
    config: { type: 'object', description: 'Champs non secrets du schéma (voir core_get_module_schema)' },
    tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 40 } },
    vaultBindings: { type: 'object', maxProperties: 10, additionalProperties: { type: 'string', minLength: 1, maxLength: 64 }, description: 'Emplacement (`credentialSlots[].id`) → id d\'un identifiant du coffre-fort' },
  }, ['moduleId', 'name'], { readOnly: false, destructive: true }),
];

// Outils cœur dont l'équivalent REST exige `admin` : refusés à un principal agissant pour un utilisateur non admin.
// Un principal sans `role` (clé API, service interne) reste borné par sa portée `modules` / `readOnly`.
const ADMIN_ONLY_TOOLS = new Set(['core_get_performance', 'core_check_system_updates', 'core_trigger_system_update', 'core_configure_instance_alerts', 'core_create_instance', 'core_list_satellite_deploy_targets', 'core_deploy_satellite', 'core_get_cluster_status', 'core_set_instance_placement', 'core_list_masters', 'core_promote_master']);
// Outils réservés aux administrateurs et aux opérateurs (comme `/api/vault`).
const STAFF_ONLY_TOOLS = new Set(['vault_list_references']);
/** Identité présentée au coffre : sans compte (clé API, appel interne), aucune entrée privée n'est accessible. */
const vaultUser = (principal) => ({ role: principal.role ?? 'admin', _id: principal.userId ?? null });
const roleAllows = (principal, t) => !principal.role || principal.role === 'admin'
  || (!ADMIN_ONLY_TOOLS.has(t.name) && (!STAFF_ONLY_TOOLS.has(t.name) || principal.role === 'operator'));

/** Erreurs Ajv lisibles : nomme la propriété en trop / le chemin fautif (le texte par défaut ne l'indique pas). */
const ajvErrors = (errors = []) => errors.map((e) => {
  const where = e.instancePath ? e.instancePath.slice(1).replaceAll('/', '.') : '(arguments)';
  if (e.keyword === 'additionalProperties') return `${where}: propriété inconnue "${e.params.additionalProperty}" (supprimez-la)`;
  if (e.keyword === 'required') return `${where}: propriété requise "${e.params.missingProperty}"`;
  if (e.keyword === 'enum') return `${where}: ${e.message} (${(e.params.allowedValues ?? []).join(', ')})`;
  return `${where}: ${e.message}`;
}).join('; ');

const INTEGRATION_RATE = { max: 10, windowMs: 60_000 };

const foldName = (v) => String(v ?? '').normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase();
// Valeur remontée par une machine distante : seul un hostname plausible est listé ou comparé.
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,252})$/;
/** `value` = id connu, sinon nom d'UNE seule entrée de `items` ({ id, name }) → son id ; aucune ou plusieurs → `value` inchangé. */
function idFromName(items, value) {
  if (items.some((i) => String(i.id) === value)) return value;
  const wanted = foldName(value);
  const hits = wanted ? items.filter((i) => foldName(i.name) === wanted) : [];
  return hits.length === 1 ? String(hits[0].id) : value;
}

/** Convertit "mod://{instanceId}/x/{name}" en { regex, vars }. */
function compileTemplate(tpl) {
  const vars = [];
  const src = tpl.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, n) => { vars.push(n); return '([^/?#]+)'; });
  return { regex: new RegExp(`^${src}$`), vars };
}

/**
 * Registre d'outils MCP partagé : utilisé par le serveur `/mcp` ET par `ctx.mcp` (modules autorisés).
 * Un « principal » `{ type, name, modules: ['*'] | ids, readOnly }` borne ce qui est visible et appelable.
 * Résultat d'un appel : `{ found, isError, value | message, durationMs }` (jamais d'exception).
 */
export function createToolRuntime({ registry, service, repos, bus, config, log, getHealth = null, getPerformance = null, getIntegrations = () => null, getStorage = () => null, getUpdater = () => null, getAlerts = () => null, getLicense = () => null, getVault = () => null, getVaultAudit = () => null, getRemote = () => null, getSatelliteDeployer = () => null, getCluster = () => null, getMasters = () => null, hasLicenseFeature = () => false }) {
  const sendLog = new Map(); // anti-abus : envois sortants par principal
  const secrets = new Map(); // id → { value, owner, exp }
  const sweepSecrets = () => { const now = Date.now(); for (const [k, v] of secrets) if (v.exp < now) secrets.delete(k); };
  const newSecret = (owner, length) => {
    sweepSecrets();
    // Plafonds : par propriétaire (un appelant ne peut pas évincer les jetons des autres) puis global.
    const mine = [...secrets].filter(([, v]) => v.owner === owner);
    if (mine.length >= SECRET_PER_OWNER) secrets.delete(mine[0][0]);
    if (secrets.size >= SECRET_MAX) secrets.delete(secrets.keys().next().value);
    const id = randomBytes(12).toString('base64url');
    // Alphabet sans caractères ambigus ni shell/SQL-sensibles : valable dans une variable d'environnement comme dans un champ mot de passe.
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const value = [...randomBytes(length)].map((b) => alphabet[b % alphabet.length]).join('');
    secrets.set(id, { value, owner, exp: Date.now() + SECRET_TTL_MS });
    return `secretref:${id}`;
  };
  /** Remplace récursivement les jetons `secretref:` par leur valeur ; { args, paths (clés d'origine), values } ou { error }. */
  function resolveRefs(principal, input) {
    const paths = new Set(); const values = [];
    let bad = false;
    const walk = (v, path) => {
      if (typeof v === 'string') {
        const m = SECRET_REF.exec(v);
        if (!m) return v;
        const e = secrets.get(m[1]);
        if (!e || e.exp < Date.now() || e.owner !== principal.name) { bad = true; return v; }
        paths.add(path); values.push(e.value);
        return e.value;
      }
      if (Array.isArray(v)) return v.map((x, i) => walk(x, `${path}[${i}]`));
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, path ? `${path}.${k}` : k)]));
      return v;
    };
    const args = walk(input, '');
    return bad ? { error: 'secretref invalide ou expiré : appelez à nouveau core_generate_secret' } : { args, paths, values };
  }
  /** Retire toute valeur résolue d'un résultat avant de le renvoyer (défense en profondeur). */
  const scrub = (out, values) => {
    if (!values.length || !out) return out;
    const clean = (t) => values.reduce((acc, v) => acc.split(v).join('********'), t);
    if (out.isError) return { ...out, message: clean(String(out.message)) };
    try { return { ...out, value: JSON.parse(clean(JSON.stringify(out.value ?? null))) }; } catch { return out; }
  };
  const MAX_BATCH_INSTANCES = 20;
  const BATCH_CONCURRENCY = 4;
  const ajv = new Ajv({ allErrors: true, strict: false, useDefaults: true });
  const validators = new Map(); // nom d'outil → fonction de validation
  let table = null;

  /**
   * Gardes d'outils (permission `mcp:guard`) : un module refuse certains outils pour certaines instances, quel que soit
   * l'appelant (Co-Pilote, /mcp, autre module), sauf lui-même. Une garde en erreur refuse l'outil (fermé par défaut).
   */
  const guards = [];
  function addGuard(moduleId, { tools, check } = {}) {
    if (!Array.isArray(tools) || !tools.length || typeof check !== 'function') throw new Error('garde d\'outils invalide : { tools: [...], check } attendu');
    guards.push({ moduleId, tools: new Set(tools), check });
  }
  async function guardRefusal(principal, name, instanceId) {
    for (const g of guards) {
      if (!g.tools.has(name) || (principal.type === 'internal' && principal.moduleId === g.moduleId)) continue;
      try {
        const r = await g.check({ tool: name, instanceId });
        if (r?.message) return String(r.message);
      } catch (e) {
        log.error({ err: e.message, tool: name, guard: g.moduleId }, 'Garde d\'outil en erreur');
        return `protection du module ${g.moduleId} indisponible : outil refusé`;
      }
    }
    return null;
  }

  /** Appels groupés : `instanceIds` (≤ MAX_BATCH_INSTANCES), chaque instance passe par callTool (droits, quota, satellite, audit). */
  const batchError = (tool, args) => {
    if (tool.noInstance || tool.singleton || !args || typeof args !== 'object') return null;
    const many = args.instanceIds !== undefined;
    if (many && args.instanceId !== undefined) return 'instanceId et instanceIds sont exclusifs';
    if (many && (!Array.isArray(args.instanceIds) || !args.instanceIds.length || args.instanceIds.length > MAX_BATCH_INSTANCES || args.instanceIds.some((x) => typeof x !== 'string' || !x))) return `instanceIds doit contenir de 1 à ${MAX_BATCH_INSTANCES} références (chaînes)`;
    if (!many && (typeof args.instanceId !== 'string' || !args.instanceId)) return 'instanceId (ou instanceIds) requis';
    return null;
  };
  /** Ni instanceId ni instanceIds : si le module n'a qu'UNE instance visible, elle est utilisée par défaut. */
  async function withDefaultInstance(principal, tool, args) {
    if (tool.noInstance || tool.singleton || (args !== undefined && args !== null && typeof args !== 'object')) return args;
    if (args?.instanceId !== undefined || args?.instanceIds !== undefined) return args;
    const visibles = (await service.list({ moduleId: tool.moduleId })).filter((i) => seesInstance(principal, i));
    return visibles.length === 1 ? { ...(args ?? {}), instanceId: String(visibles[0].id) } : args;
  }
  async function callBatch(principal, name, tool, args, opts) {
    const { instanceIds, ...rest } = args;
    const targets = new Map(); // id → { instanceId, name } ; références inconnues → erreur individuelle
    const results = [];
    const order = [];
    let skipped = 0;
    for (const ref of instanceIds) {
      const inst = await publicInstanceByRef(principal, ref, tool.moduleId);
      if (!inst || inst.moduleId !== tool.moduleId) { order.push({ ref, error: `instance introuvable pour le module ${tool.moduleId}` }); continue; }
      if (!inst.enabled) { skipped++; continue; } // instance désactivée : ignorée, les autres sont traitées
      if (!targets.has(String(inst.id))) { targets.set(String(inst.id), { instanceId: String(inst.id), name: inst.name }); order.push({ id: String(inst.id) }); }
    }
    const done = new Map();
    const queue = [...targets.values()];
    await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, queue.length) }, async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        const r = await callTool(principal, name, { ...rest, instanceId: t.instanceId }, opts);
        done.set(t.instanceId, r.isError ? { ...t, ok: false, error: r.message } : { ...t, ok: true, value: r.value });
      }
    }));
    for (const o of order) results.push(o.error ? { instanceId: o.ref, ok: false, error: o.error } : done.get(o.id));
    const okCount = results.filter((x) => x.ok).length;
    const value = { results, okCount, errorCount: results.length - okCount, ...(skipped ? { skippedDisabled: skipped } : {}) };
    if (!results.length && skipped) return err('instance désactivée : aucune instance active parmi celles demandées');
    return okCount === 0 ? { found: true, isError: true, message: `échec sur toutes les instances : ${JSON.stringify(value)}`, value } : res(value);
  }

  /** Table des outils/ressources des modules chargés (calculée une fois, le registre ne change pas à chaud). */
  function build() {
    const tools = new Map();
    const resources = [];
    for (const entry of registry.values()) {
      if (entry.status !== 'loaded') continue;
      for (const t of entry.manifest.mcp?.tools ?? []) {
        const base = t.inputSchema ?? { type: 'object', properties: {} };
        // `noInstance` : outil sans instance configurée (cible en arguments, outil transverse…), aucun instanceId.
        // Module `singleton` : instanceId facultatif, l'unique instance est résolue côté serveur.
        const readOnly = t.readOnly === true;
        const noInstance = t.noInstance === true;
        const singleton = entry.manifest.singleton === true;
        const required = (base.required ?? []).filter((r) => r !== 'instanceId');
        const inputSchema = noInstance ? { ...base, type: 'object' } : {
          ...base, type: 'object',
          properties: {
            ...(base.properties ?? {}),
            instanceId: { type: 'string', description: singleton ? 'Facultatif : ce module n\'a qu\'une instance, utilisée par défaut' : 'Facultatif s\'il n\'existe qu\'une seule instance du module (utilisée par défaut). ' + 'Identifiant de l\'instance cible, ou son nom exact, ou le hostname de la machine (voir ologicos_list_instances). Exclusif avec instanceIds.' },
            ...(singleton ? {} : { instanceIds: { type: 'array', minItems: 1, maxItems: MAX_BATCH_INSTANCES, items: { type: 'string', maxLength: 200 }, description: `Alternative à instanceId : exécute le même outil, avec les mêmes autres arguments, sur plusieurs instances (${MAX_BATCH_INSTANCES} max) en UN seul appel. Résultat : { results: [{ instanceId, name, ok, value | error }] }. Exclusif avec instanceId.` } }),
          },
          required,
        };
        tools.set(t.name, {
          moduleId: entry.moduleId, entry, handler: t.handler, readOnly, destructive: t.destructive === true, noInstance, singleton,
          timeoutMs: (t.timeoutSec ?? 0) * 1000,
          approvalSecrets: t.approvalSecrets ?? null, verify: t.verify ?? null, internal: t.internal === true, adminOnly: t.adminOnly === true, satelliteRoute: t.satelliteRoute ?? null,
          def: { name: t.name, description: t.description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly && t.destructive === true, openWorldHint: true } },
        });
        validators.set(t.name, ajv.compile(inputSchema));
      }
      for (const r of entry.manifest.mcp?.resources ?? []) resources.push({ moduleId: entry.moduleId, entry, ...r, ...compileTemplate(r.uriTemplate) });
    }
    return { tools, resources };
  }
  const T = () => (table ??= build());
  // Un outil devenu `noInstance` tolère l'`instanceId` que d'anciens clients envoient encore, sauf s'il le déclare lui-même.
  const ownsInstanceId = (tool) => tool.noInstance && !!tool.def.inputSchema.properties?.instanceId;
  const argsFor = (tool, args) => {
    if (!tool?.noInstance || ownsInstanceId(tool) || !args || !('instanceId' in args)) return args;
    const { instanceId: _ignored, ...rest } = args;
    return rest;
  };

  // Outil `internal` : service inter-modules, réservé aux principaux qui le demandent explicitement (jamais /mcp ni le Co-Pilote).
  const reachable = (principal, t) => canAccessModule(principal, t.moduleId) && (!t.internal || (principal.type === 'internal' && principal.internal === true))
    // `adminOnly` : rôle admin explicite. Un principal sans rôle (clé API, service interne) est refusé, contrairement aux outils du cœur.
    && (!t.adminOnly || principal.role === 'admin');
  const visible = (principal, t) => reachable(principal, t) && (!principal.readOnly || t.readOnly);
  const audit = (principal, type, severity, e, payload) => bus.emit({ type, severity, persist: true, moduleId: e.moduleId ?? null, instanceId: e.instanceId ?? null, payload: { key: principal.name, ...payload } });
  const res = (value) => ({ found: true, isError: false, value });
  const err = (message) => ({ found: true, isError: true, message: String(message).slice(0, 500) });

  /**
   * Appelle un handler MCP (outil ou ressource) : en local, ou sur le satellite si l'instance lui est déléguée.
   * Hors ligne → erreur générique (jamais d'exécution de secours sur le maître : la cible n'y est pas joignable).
   */
  async function invoke(entry, handler, args, { instance, signal, principal, timeoutMs = config.mcpToolTimeoutMs, satelliteId = null }) {
    const satId = satelliteId ?? (instance?.satelliteId ? String(instance.satelliteId) : null);
    if (!satId) return entry.handlers.mcp[handler](args, { ...entry.ctx, instance, signal, principal });
    const hub = getRemote();
    if (!hub?.isOnline(satId)) throw new Error('satellite hors ligne');
    return hub.callTool(satId, { moduleId: entry.moduleId, handler, args, instance, principal, timeoutMs, signal });
  }

  /**
   * Outil `noInstance` à `satelliteRoute` : le satellite de l'instance désignée exécute l'outil (la cible n'est joignable que de son site).
   * → { satId } | { error } | null (exécution locale). Le satellite doit déjà héberger une instance activée du module.
   */
  async function satelliteOf(principal, tool, args) {
    const r = tool.satelliteRoute;
    const raw = String(args?.[r.refArg ?? r.instanceArg] ?? '');
    const id = r.refArg ? raw.slice(raw.indexOf(':') + 1) : raw;
    if (!id) return null;
    let inst; try { inst = await service.get(id); } catch { return null; }
    if (r.instanceArg && (inst.moduleId !== tool.moduleId || !canAccessModule(principal, inst.moduleId) || !seesInstance(principal, inst))) return { error: `instance introuvable pour le module ${tool.moduleId} : ${id}` };
    if (!inst.satelliteId) return null;
    const satId = String(inst.satelliteId);
    const hosted = hostedBy(registry, await service.list({}), satId).has(tool.moduleId);
    return hosted ? { satId } : { error: `aucune instance du module ${tool.moduleId} n'est assignée au satellite de cette cible` };
  }

  /** Instance privée d'un autre utilisateur : invisible pour un principal qui agit pour un utilisateur (`userId`). */
  const seesInstance = (principal, inst) => !principal.userId || canSee({ _id: principal.userId, role: principal.role ?? 'operator' }, inst);

  async function instanceFor(principal, instanceId, moduleId) {
    let inst;
    try { inst = await service.getDecrypted(instanceId, moduleId); } catch { return null; }
    if (!canAccessModule(principal, inst.moduleId) || !seesInstance(principal, inst)) return null;
    return inst;
  }

  /** Hostname de la machine d'une instance, si son module le connaît (hook `instanceHostname`). */
  async function hostnameOf(moduleId, id) {
    try {
      const h = await registry.get(moduleId)?.handlers?.instanceHostname?.(String(id));
      return typeof h === 'string' && HOSTNAME.test(h) ? h : null;
    } catch { return null; }
  }

  /**
   * `instanceId` reçu d'un appelant : les LLM y mettent parfois le nom de l'instance ou le hostname de la machine.
   * Résolu parmi les seules instances visibles : id, puis nom, puis hostname, et seulement s'il désigne UNE instance.
   */
  async function resolveInstanceRef(principal, value, moduleId = null) {
    if (typeof value !== 'string' || !value) return value;
    const list = (await service.list({ moduleId: moduleId ?? undefined })).filter((i) => canAccessModule(principal, i.moduleId) && seesInstance(principal, i));
    const wanted = foldName(value);
    if (!wanted || list.some((i) => String(i.id) === value || foldName(i.name) === wanted)) return idFromName(list, value);
    const names = await Promise.all(list.map((i) => hostnameOf(i.moduleId, i.id)));
    const hits = list.filter((_, k) => names[k] && foldName(names[k]) === wanted);
    return hits.length === 1 ? String(hits[0].id) : value;
  }

  /**
   * Suite d'un « instance introuvable » : les identifiants réellement utilisables (instances visibles seulement), pour que
   * l'appelant n'en invente pas un autre. Liste bornée pour tenir dans un message d'erreur.
   */
  async function instanceHint(principal, moduleId = null) {
    const list = (await service.list({ moduleId: moduleId ?? undefined })).filter((i) => canAccessModule(principal, i.moduleId) && seesInstance(principal, i));
    if (!list.length) return ' — aucune instance accessible : ne pas inventer d\'identifiant';
    const shown = [];
    let size = 0;
    for (const i of list) {
      const entry = JSON.stringify({ instanceId: String(i.id), name: String(i.name).slice(0, 60), ...(moduleId ? {} : { moduleId: i.moduleId }) });
      if (shown.length === 10 || size + entry.length > 360) break;
      shown.push(entry); size += entry.length + 1;
    }
    const more = list.length > shown.length ? ' (liste complète : ologicos_list_instances)' : '';
    return ` — instances disponibles : ${shown.join(' ')}${more}`;
  }

  // Vue publique (secrets masqués, rien de déchiffré) pour les outils du cœur.
  async function publicInstanceFor(principal, instanceId) {
    let inst;
    try { inst = await service.get(instanceId); } catch { return null; }
    return canAccessModule(principal, inst.moduleId) && seesInstance(principal, inst) ? inst : null;
  }

  /** Instance publique par id, sinon par nom (la liste n'est lue que si l'id ne donne rien). */
  async function publicInstanceByRef(principal, value, moduleId = null) {
    const inst = await publicInstanceFor(principal, value);
    if (inst) return inst;
    const id = await resolveInstanceRef(principal, value, moduleId);
    return id === value ? null : publicInstanceFor(principal, id);
  }

  /** Outils visibles par le principal : définitions MCP (nom, description, inputSchema, annotations). */
  function listTools(principal) {
    return [
      ...CORE_TOOLS.filter((t) => roleAllows(principal, t) && (!principal.readOnly || t.readOnly)).map(({ readOnly, destructive, ...d }) => d),
      ...[...T().tools.values()].filter((t) => visible(principal, t)).map((t) => t.def),
    ];
  }

  /** Même liste, enrichie des métadonnées de classification (module, lecture seule, destructif). */
  function describeTools(principal) {
    return [
      ...CORE_TOOLS.filter((t) => roleAllows(principal, t) && (!principal.readOnly || t.readOnly)).map((t) => ({ name: t.name, moduleId: null, description: t.description, inputSchema: t.inputSchema, readOnly: t.readOnly, destructive: t.destructive })),
      ...[...T().tools.values()].filter((t) => visible(principal, t)).map((t) => ({
        name: t.def.name, moduleId: t.moduleId, description: t.def.description, inputSchema: t.def.inputSchema, readOnly: t.readOnly, destructive: t.destructive,
        ...(t.noInstance ? { noInstance: true } : {}),
        ...(t.approvalSecrets ? { approvalSecrets: t.approvalSecrets } : {}),
        ...(t.verify ? { verify: t.verify } : {}),
      })),
    ];
  }

  const fieldsHint = (fields) => `Champs de config attendus : ${fields.map((f) => `${f.key}${isSecretField(f) ? ' (secret : jeton secretref)' : ''}${f.required && f.default === undefined ? ' [requis]' : ''}`).join(', ')}. \`name\` (nom de l'instance) est distinct des champs de config.`;
  function createError(e, hint) {
    if (e.vault) return `coffre-fort : liaison refusée (${e.code}${e.vault.slot ? `, emplacement ${e.vault.slot}` : ''})`;
    if (e.code === 'LICENSE_INSTANCE_LIMIT_REACHED') return 'quota de licence atteint (LICENSE_INSTANCE_LIMIT_REACHED)';
    if (e.statusCode === 400) return `configuration invalide : ${(e.details ?? [e.message]).join('; ')}. ${hint ?? ''}`.trim();
    if (e.statusCode === 404 || e.statusCode === 409) return e.message;
    return 'création impossible';
  }
  /** Normalise et valide une création SANS écrire : { error } ou { body, draft, secretKeys, given, fieldsHint } (partagé par l'appel réel et le test à blanc). */
  async function prepareCreate(principal, args, meta = {}) {
    const entry = registry.get(args.moduleId);
    const fields = entry?.manifest?.instanceConfig?.schema ?? [];
    const secretFields = fields.filter(isSecretField);
    const secretKeys = secretFields.map((f) => f.key);
    const config = { ...(args.config ?? {}) };
    // Convention fréquente des modules : le champ de config `instanceName` reprend le nom de l'instance s'il est omis.
    if (fields.some((f) => f.key === 'instanceName') && (config.instanceName === undefined || config.instanceName === '')) config.instanceName = args.name;
    const given = Object.keys(config).filter((k) => secretKeys.includes(k) && config[k] !== undefined && config[k] !== null && config[k] !== '');
    const plain = given.filter((k) => !meta.refPaths?.has(`config.${k}`));
    const hint = fieldsHint(fields);
    if (plain.length) return { error: `champs secrets refusés (${plain.join(', ')}) : utilisez un jeton core_generate_secret, ou laissez l'administrateur les saisir dans l'interface du module. ${hint}` };
    const bindings = args.vaultBindings && Object.keys(args.vaultBindings).length ? args.vaultBindings : null;
    const vault = bindings ? getVault() : null;
    if (bindings && !vault) return { error: 'coffre-fort indisponible' };
    if (bindings && !principal.role && !principal.modules.includes('*')) return { error: 'accès au coffre-fort refusé pour cette clé' };
    let bound = null; let targetAllowed = true;
    if (bindings) {
      try { bound = await vault.resolveBindings(entry.manifest, bindings, { user: vaultUser(principal) }); } catch (e) { if (!e?.vault) throw e; return { error: createError(e) }; }
      given.push(...secretKeys.filter((k) => Object.hasOwn(bound.values, k) && !given.includes(k)));
    }
    let draft = !secretFields.filter((f) => f.required).every((f) => given.includes(f.key));
    const body = { name: args.name, config, tags: args.tags, ...(bindings ? { vaultBindings: bindings } : {}) };
    let validated;
    try { validated = await service.validateCreate(args.moduleId, body, { draft }); } catch (e) { return { error: createError(e, hint) }; }
    if (bound) {
      // Un identifiant ne part vers une cible choisie par l'IA que si un administrateur a autorisé cette cible ;
      // sinon l'instance reste désactivée jusqu'à ce qu'un humain la vérifie (tient sans approbation et face à une injection).
      try { vault.assertTargets({ role: 'mcp' }, entry.manifest, { ...validated.config, ...bound.values }, bound.entries); } catch (e) {
        if (e.code !== 'VAULT_TARGET_NOT_ALLOWED') throw e;
        targetAllowed = false; draft = true;
      }
    }
    return { body, draft, secretKeys, given, targetAllowed, credentials: bound?.entries ?? [], fieldsHint: hint };
  }

  /** `NOTHING_TO_DO` n'est pas un échec : l'état demandé est déjà atteint. */
  const NOTHING_TO_DO = 'NOTHING_TO_DO';
  const nothing = (message) => ({ status: 'nothing_to_do', ...(message ? { message: String(message).slice(0, 300) } : {}) });

  /**
   * Convention facultative `<handler>Precheck(args, ctx)` d'un outil modificateur : répond `{ nothingToDo: true, message? }` à partir
   * des SEULES informations déjà connues (cache, base), sans contacter la cible ni rien écrire. Absente, en erreur ou dans le
   * doute : l'appel suit son cours normal. Instance déléguée à un satellite : ignorée (son cache n'est pas ici).
   * → null, ou { message } si AUCUNE des cibles n'a quoi que ce soit à faire.
   */
  async function nothingToDo(principal, tool, refs, args) {
    const check = tool.entry.status === 'loaded' ? tool.entry.handlers?.mcp?.[`${tool.handler}Precheck`] : null;
    if (typeof check !== 'function' || !refs.length) return null;
    const { instanceId: _id, instanceIds: _ids, ...rest } = args;
    const messages = [];
    for (const ref of refs) {
      const instance = await publicInstanceByRef(principal, ref, tool.moduleId);
      if (!instance || instance.moduleId !== tool.moduleId || !instance.enabled || instance.satelliteId) return null;
      let r;
      try { r = await check(rest, { ...tool.entry.ctx, instance, principal }); } catch { return null; }
      if (r?.nothingToDo !== true) return null;
      messages.push(refs.length > 1 ? `${instance.name}: ${r.message ?? ''}` : r.message ?? '');
    }
    return { message: messages.filter(Boolean).join(' ') };
  }

  /**
   * Test à blanc AVANT toute approbation humaine : mêmes contrôles que l'appel réel (droits, schéma d'arguments, jetons secretref,
   * et pour core_create_instance : config, doublon, singleton, quota) sans rien exécuter ni écrire. → { ok, nothingToDo? } | { ok:false, message }.
   */
  async function precheck(principal, name, args = {}) {
    const core = CORE_TOOLS.find((t) => t.name === name);
    const tool = core ? null : T().tools.get(name);
    if (!core && (!tool || !reachable(principal, tool))) return { ok: false, message: 'outil inconnu' };
    if (core && !roleAllows(principal, core)) return { ok: false, message: 'outil réservé aux administrateurs' };
    if (principal.readOnly && !(core ?? tool).readOnly) return { ok: false, message: 'lecture seule : outil refusé' };
    const validate = core ? ajv.compile(core.inputSchema) : validators.get(name);
    args = argsFor(tool, args);
    let targets = [];
    if (tool) {
      args = await withDefaultInstance(principal, tool, args);
      const bErr = batchError(tool, args);
      if (bErr) return { ok: false, message: bErr };
      if (Array.isArray(args.instanceIds)) {
        const unknown = [];
        for (const ref of args.instanceIds) {
          const inst = await publicInstanceByRef(principal, ref, tool.moduleId);
          if (!inst || inst.moduleId !== tool.moduleId) unknown.push(ref);
        }
        if (unknown.length) return { ok: false, message: `instances introuvables pour le module ${tool.moduleId} : ${unknown.join(', ')}` };
        const { instanceIds, ...single } = args;
        targets = instanceIds;
        args = { ...single, instanceId: 'x' };
      } else if (!tool.noInstance && args.instanceId) targets = [args.instanceId];
    }
    if (!validate(args)) return { ok: false, message: `arguments invalides : ${ajvErrors(validate.errors)}` };
    const rr = resolveRefs(principal, args);
    if (rr.error) return { ok: false, message: rr.error };
    if (name === 'core_create_instance') {
      const entry = registry.get(args.moduleId);
      if (!entry || entry.status !== 'loaded' || !canAccessModule(principal, args.moduleId)) return { ok: false, message: 'module introuvable' };
      const prep = await prepareCreate(principal, rr.args, { refPaths: rr.paths });
      if (prep.error) return { ok: false, message: scrub(err(prep.error), rr.values).message };
    }
    if (tool && !tool.noInstance) {
      // Refus connu d'avance : aucune carte d'approbation pour un appel qui serait rejeté.
      for (const ref of targets) {
        const inst = await publicInstanceByRef(principal, ref, tool.moduleId);
        const refusal = inst && await guardRefusal(principal, name, String(inst.id));
        if (refusal) return { ok: false, message: targets.length > 1 ? `${inst.name} : ${refusal}` : refusal };
      }
    }
    if (tool && !tool.readOnly) {
      const none = await nothingToDo(principal, tool, targets, rr.args);
      if (none) return { ok: true, nothingToDo: none };
    }
    return { ok: true };
  }

  async function callCore(principal, name, args, meta = {}) {
    switch (name) {
      case 'ologicos_list_modules': {
        const counts = {};
        for (const i of await service.list()) counts[i.moduleId] = (counts[i.moduleId] ?? 0) + 1;
        return res([...registry.values()].filter((e) => canAccessModule(principal, e.moduleId)).map((e) => ({
          id: e.moduleId, status: e.status, category: e.manifest?.category ?? null, version: e.manifest?.version ?? null, connectors: e.manifest?.connectors ?? [],
          instances: counts[e.moduleId] ?? 0,
          ...(e.manifest?.copilot?.aliases?.length ? { aliases: e.manifest.copilot.aliases } : {}),
          ...(e.manifest?.copilot?.provisioning ? { provisionable: true } : {}),
          tools: [...T().tools.values()].filter((t) => t.moduleId === e.moduleId && visible(principal, t)).map((t) => t.def.name),
          ...(e.status !== 'loaded' ? { error: e.error } : {}),
        })));
      }
      case 'ologicos_list_instances': {
        if (args.moduleId && !canAccessModule(principal, args.moduleId)) return res([]);
        const list = await service.list({ moduleId: args.moduleId });
        const visibleList = list.filter((i) => canAccessModule(principal, i.moduleId) && seesInstance(principal, i));
        const hostnames = await Promise.all(visibleList.map((i) => hostnameOf(i.moduleId, i.id)));
        return res(visibleList.map(({ id, moduleId, name: n, enabled, status, lastSeenAt, tags, config, placement }, k) => ({
          instanceId: id, moduleId, name: n, ...(hostnames[k] ? { hostname: hostnames[k] } : {}), enabled, status, lastSeenAt, tags,
          ...(placement && placement.mode !== 'single' ? { placement: { mode: placement.mode, nodes: placement.nodes.map((x) => x ?? 'master') } } : {}),
          // Cible réseau non secrète (hôte + ports) : sert par ex. à relier une base déployée sur un hôte Docker à son module.
          target: { host: targetKeyOf(config, registry.get(moduleId)?.manifest?.targetKey), ports: portsOf(config) },
        })));
      }
      case 'ologicos_get_instance_status': {
        const inst = await publicInstanceByRef(principal, args.instanceId);
        if (!inst) return err(`instance introuvable${await instanceHint(principal)}`);
        const [jobs, events] = await Promise.all([
          repos.jobs?.list({ instanceId: inst.id }) ?? [],
          repos.events?.list({ instanceId: inst.id, limit: 5 }) ?? [],
        ]);
        return res({
          instanceId: inst.id, moduleId: inst.moduleId, name: inst.name, enabled: inst.enabled, status: inst.status, lastSeenAt: inst.lastSeenAt,
          jobs: jobs.map((j) => ({ jobId: j.jobId, enabled: j.enabled, intervalMs: j.intervalMs, lastRunAt: j.lastRunAt, lastStatus: j.lastStatus, lastError: j.lastError, consecutiveFailures: j.consecutiveFailures })),
          recentEvents: events.map((e) => ({ ts: e.ts, type: e.type, severity: e.severity, payload: e.payload })),
        });
      }
      case 'core_get_scheduler_health': {
        if (!getHealth) return err('planificateur indisponible');
        // Les pools sont globaux : visibles seulement d'un principal à accès complet.
        return res(await getHealth({ canAccess: (m) => canAccessModule(principal, m), includePool: principal.modules.includes('*') }));
      }
      case 'core_get_performance': {
        if (!getPerformance) return err('télémétrie indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        return res(await getPerformance());
      }
      case 'vault_list_references': {
        const vault = getVault(); if (!vault) return err('coffre-fort indisponible');
        if (!principal.role && !principal.modules.includes('*')) return err('accès au coffre-fort refusé pour cette clé');
        // Un opérateur ne voit que ce que `/api/vault` lui montrerait. Projection par liste blanche.
        const rows = await vault.list(vaultUser(principal));
        return res(rows.map(({ id, label, type, folder, usernamePreview, usageCount, expiresAt }) => ({ id, label, type, folder, usernamePreview, usageCount, expiresAt })));
      }
      case 'core_get_license': {
        const lic = getLicense(); if (!lic) return err('licence indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        await lic.refreshCount().catch(() => {});
        const { licenseId: _id, ...st } = lic.getStatus();
        return res(st);
      }
      case 'core_get_cluster_status': {
        const cl = getCluster(); if (!cl) return err('cluster indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        return res(await cl.status());
      }
      case 'core_list_masters': case 'core_promote_master': {
        const ms = getMasters(); if (!ms) return err('gestion des maîtres indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        if (name === 'core_list_masters') return res(await ms.view());
        try { return res(await ms.promote(args.masterId)); } catch (e) { return err(`bascule refusée (${String(e.code ?? 'ERROR').slice(0, 40)})`); }
      }
      case 'core_set_instance_placement': {
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        const inst = await publicInstanceByRef(principal, args.instanceId);
        if (!inst) return err('instance introuvable');
        try {
          const updated = await service.update(inst.id, { placement: { mode: args.mode, nodes: args.nodes.map((n) => (n === 'master' ? null : n)), ...(args.failback !== undefined ? { failback: args.failback } : {}), ...(args.graceSeconds !== undefined ? { graceSeconds: args.graceSeconds } : {}) } });
          return res({ instanceId: updated.id, placement: updated.placement, active: updated.satelliteId ?? 'master' });
        } catch (e) { return err(`placement refusé (${String(e.code ?? e.message).slice(0, 60)})`); }
      }
      case 'core_list_satellite_deploy_targets': {
        const dep = getSatelliteDeployer(); if (!dep) return err('satellites indisponibles');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        return res(await dep.targets());
      }
      case 'core_deploy_satellite': {
        const dep = getSatelliteDeployer(); if (!dep) return err('satellites indisponibles');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        if (!hasLicenseFeature('satellites')) return err('fonctionnalité réservée à l\'édition Enterprise');
        const master = dep.defaultMaster(); if (!master) return err('OLOGICOS_SATELLITE_PUBLIC_HOST requis pour déployer depuis un outil MCP');
        try {
          const r = await dep.start({ name: args.name, siteLabel: args.siteLabel, target: { kind: args.kind, instanceId: args.targetInstanceId }, mode: args.mode, ...master });
          return res({ started: true, satelliteId: r.deploymentId });
        } catch (e) { return err(`déploiement impossible (${e.code ?? 'ERROR'})`); }
      }
      case 'core_check_system_updates': {
        const up = getUpdater(); if (!up) return err('module de mise à jour indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        const st = args.refresh ? await up.check() : up.status();
        const l = st.latest;
        return res({
          currentVersion: st.currentVersion, enabled: st.enabled, updateAvailable: st.updateAvailable, checkedAt: st.checkedAt, lastError: st.lastError, deploymentMode: st.deploymentMode, updating: !!st.running,
          latest: l ? { tag: l.tagName, version: l.version, kind: l.kind, publishedAt: l.publishedAt, url: l.htmlUrl, summary: l.body.slice(0, 1500) } : null,
        });
      }
      case 'core_trigger_system_update': {
        const up = getUpdater(); if (!up) return err('module de mise à jour indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        const hits = (sendLog.get(`upd:${principal.name}`) ?? []).filter((t) => Date.now() - t < 10 * 60_000);
        if (hits.length >= 2) return err('trop de tentatives (limite 2 par 10 minutes)');
        sendLog.set(`upd:${principal.name}`, [...hits, Date.now()]);
        try {
          const r = await up.apply({ targetTag: args.targetTag, mode: 'manual', actor: `mcp:${principal.name}` });
          return res({ started: true, historyId: r.historyId, tag: r.tag, version: r.version });
        } catch (e) { return err(`mise à jour impossible (${e.code ?? 'ERROR'})`); }
      }
      case 'core_list_integrations': {
        const svc = getIntegrations(); if (!svc) return err('connecteurs indisponibles');
        return res((await svc.options({ category: args.category })).filter((o) => o.enabled).map(({ id, name: n, driver, category, isDefault }) => ({ instanceId: id, name: n, driver, category, isDefault })));
      }
      case 'core_send_notification': {
        const svc = getIntegrations(); if (!svc) return err('connecteurs indisponibles');
        if (!principal.modules.includes('*')) return err('accès aux connecteurs refusé pour cette clé');
        const hits = (sendLog.get(principal.name) ?? []).filter((t) => Date.now() - t < INTEGRATION_RATE.windowMs);
        if (hits.length >= INTEGRATION_RATE.max) return err('trop d\'envois (limite 10 par minute)');
        sendLog.set(principal.name, [...hits, Date.now()]);
        const f = svc.facadeFor('mcp');
        const options = args.instanceId ? await svc.options() : [];
        const ref = idFromName(options, args.instanceId);
        const target = options.find((o) => o.id === ref) ?? null;
        if (args.instanceId && !target) return err('connecteur introuvable');
        const r = target?.category === 'email'
          ? await f.email.send({ instanceId: target.id, to: args.to, subject: args.title, hud: { title: args.title, message: args.message, severity: args.severity } })
          : target?.category === 'storage' ? { ok: false, code: 'INVALID_CATEGORY' }
          : await f.notify({ instanceId: target?.id, severity: args.severity, title: args.title, message: args.message });
        return r.ok ? res({ delivered: true }) : err(`envoi impossible (${r.code})`);
      }
      case 'core_storage_list_files': {
        const svc = getIntegrations(); if (!svc) return err('connecteurs indisponibles');
        if (!principal.modules.includes('*')) return err('accès aux connecteurs refusé pour cette clé');
        try {
          const options = await svc.options({ category: 'storage' });
          const ref = args.instanceId ? idFromName(options, args.instanceId) : args.instanceId;
          // Même droit IA que le gestionnaire de fichiers : fermé tant qu'un administrateur ne l'a pas ouvert.
          const id = ref ?? options.find((o) => o.isDefault)?.id;
          const storage = getStorage();
          if (id && storage && (await storage.levelOf({ role: principal.role ?? null, ai: true }, `system:${id}`)) === 'none') return err('accès de l\'IA à ce stockage non autorisé (à ouvrir par un administrateur)');
          const files = await svc.facadeFor('mcp').storage.list({ instanceId: ref, prefix: args.prefix ?? '' });
          return res(files.slice(0, 200).map(({ id, path, name: n, size, modifiedAt }) => ({ id, path, name: n, size, modifiedAt })));
        } catch (e) { return err(`listage impossible (${e.code ?? 'FAILED'})`); }
      }
      case 'core_get_module_provisioning': {
        const kw = String(args.keyword).toLowerCase().trim();
        const hits = [];
        for (const e of registry.values()) {
          const prov = e.status === 'loaded' ? e.manifest?.copilot?.provisioning : null;
          if (!prov || !canAccessModule(principal, e.moduleId)) continue;
          const names = [e.moduleId, ...(e.manifest.copilot.aliases ?? [])];
          const image = prov.images.find((i) => i.match.some((m) => kw.includes(m) || m.includes(kw)));
          if (image || names.some((n) => kw.includes(n) || n.includes(kw))) hits.push({ e, prov, image: image ?? prov.images[0] });
        }
        if (!hits.length) return err('aucun module ne déclare de provisionnement pour ce mot-clé');
        const { e, prov, image } = hits[0];
        return res({
          moduleId: e.moduleId, singleton: e.manifest.singleton === true,
          container: { image: image.image, containerPort: image.port, dataPath: image.dataPath ?? null, env: image.env ?? [] },
          instanceConfig: prov.instanceConfig, healthTool: prov.healthTool ?? null,
          otherCandidates: hits.slice(1).map((h) => h.e.moduleId),
          steps: [
            'core_generate_secret → jeton',
            'docker_manager_list_containers : choisir un port hôte libre',
            'docker_manager_deploy_container (image, ports, env avec {secret} = jeton, isSecret) après annonce du plan',
            'docker_manager_inspect_container jusqu\'à ce que le conteneur tourne',
            'core_create_instance (moduleId, instanceConfig avec {host}/{port}/{secret}/{name} remplacés)',
            'healthTool pour vérifier la connexion',
          ],
        });
      }
      case 'core_list_recipes': {
        const out = [];
        for (const e of registry.values()) {
          if (e.status !== 'loaded' || !canAccessModule(principal, e.moduleId) || (args.moduleId && args.moduleId !== e.moduleId)) continue;
          for (const r of e.manifest?.copilot?.recipes ?? []) {
            out.push({ id: `${e.moduleId}.${r.id}`, moduleId: e.moduleId, category: e.manifest.category ?? null, description: r.description, triggers: r.triggers, tools: r.tools, steps: r.steps });
          }
        }
        return res(out);
      }
      case 'core_generate_secret':
        return res({ ref: newSecret(principal.name, args.length ?? 24), note: 'Utilisez ce jeton tel quel comme valeur de champ secret ; la valeur reste inconnue de vous.' });
      case 'core_get_module_schema':
      case 'core_create_instance': {
        const entry = registry.get(args.moduleId);
        if (!entry || entry.status !== 'loaded' || !canAccessModule(principal, args.moduleId)) return err('module introuvable');
        const fields = entry.manifest.instanceConfig?.schema ?? [];
        if (name === 'core_get_module_schema') {
          return res({
            moduleId: args.moduleId, singleton: entry.manifest.singleton === true,
            ...(slotsOf(entry.manifest).length ? { credentialSlots: slotsOf(entry.manifest).map((s) => ({ id: s.id, label: s.label, types: [...new Set(s.accepts.map((a) => a.type))] })) } : {}),
            fields: fields.map((f) => ({ key: f.key, type: isSecretField(f) ? 'secret' : f.type, required: f.required === true, ...(f.default !== undefined && !isSecretField(f) ? { default: f.default } : {}), ...(f.options ? { options: f.options } : {}), ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}) })),
          });
        }
        const prep = await prepareCreate(principal, args, meta);
        if (prep.error) return err(prep.error);
        try {
          const inst = await service.create(args.moduleId, prep.body, null, { draft: prep.draft });
          for (const credential of prep.credentials) {
            const row = auditRow({ currentUser: { _id: `mcp:${principal.name}`, email: `mcp:${principal.name}` } }, 'ATTACH', { credential });
            await getVaultAudit()?.insert(row).catch((e) => log.error({ err: e.message }, 'Audit du coffre non enregistré'));
          }
          return res({
            created: true, instanceId: inst.id, moduleId: inst.moduleId, name: inst.name, enabled: inst.enabled,
            secretsToProvide: prep.secretKeys.filter((k) => !prep.given.includes(k)),
            next: inst.enabled ? 'Instance active.' : !prep.targetAllowed ? 'Cible hors des cibles autorisées de l\'identifiant du coffre : un administrateur doit vérifier l\'hôte puis activer l\'instance.' : 'Complétez les secrets puis activez l\'instance dans l\'interface du module.',
          });
        } catch (e) { return err(createError(e, prep.fieldsHint)); }
      }
      case 'core_list_instance_alerts':
      case 'core_configure_instance_alerts': {
        const svc = getAlerts(); if (!svc) return err('alertes indisponibles');
        const inst = await publicInstanceByRef(principal, args.instanceId, args.moduleId);
        if (!inst || (args.moduleId && inst.moduleId !== args.moduleId)) return err('instance introuvable');
        try {
          if (name === 'core_list_instance_alerts') {
            const v = await svc.get(inst.id);
            return res({ instanceId: v.instanceId, moduleId: v.moduleId, pollingIntervalSec: v.intervalSec, alerts: v.definitions.map((d, i) => ({ eventKey: d.eventKey, label: d.label, ...v.effective[i], hasThreshold: !!d.defaultThreshold, thresholdUnit: d.defaultThreshold?.unit ?? null })) });
          }
          const { instanceId: _ref, moduleId: _module, eventKey, ...patch } = args;
          const v = await svc.patchOne(inst.id, eventKey, patch, { moduleId: inst.moduleId });
          const eff = v.effective.find((e) => e.eventKey === eventKey);
          return res({ updated: true, eventKey, effective: eff });
        } catch (e) { return err(e.statusCode === 400 ? `politique invalide : ${(e.details ?? []).join('; ')}` : e.statusCode === 404 ? 'alerte ou instance introuvable' : 'mise à jour impossible'); }
      }
      case 'ologicos_get_recent_events': {
        if (args.moduleId && !canAccessModule(principal, args.moduleId)) return res([]);
        let { instanceId } = args;
        if (instanceId) {
          const inst = await publicInstanceByRef(principal, instanceId, args.moduleId);
          if (!inst) return err('instance introuvable');
          instanceId = inst.id;
        }
        const rows = (await repos.events?.list({ moduleId: args.moduleId, instanceId, severity: args.severity, limit: args.limit ?? 20 })) ?? [];
        return res(rows.filter((e) => !e.moduleId || canAccessModule(principal, e.moduleId)).map((e) => ({ ts: e.ts, type: e.type, severity: e.severity, moduleId: e.moduleId, instanceId: e.instanceId, payload: e.payload })));
      }
    }
    return null;
  }

  /**
   * Appelle un outil (cœur ou module) pour un principal : autorisation, validation Ajv, résolution de l'instance,
   * délai, audit des outils non « lecture seule ». `signal` (optionnel) annule l'appel.
   */
  async function callTool(principal, name, args = {}, { signal } = {}) {
    const core = CORE_TOOLS.find((t) => t.name === name);
    if (core) {
      if (!roleAllows(principal, core)) {
        audit(principal, 'core.mcp.denied', 'warning', {}, { tool: name, reason: 'admin_only' });
        return err('outil réservé aux administrateurs');
      }
      if (principal.readOnly && !core.readOnly) {
        audit(principal, 'core.mcp.denied', 'warning', {}, { tool: name, reason: 'key_read_only' });
        return err('cette clé API est en lecture seule : outil refusé');
      }
      const v = ajv.compile(core.inputSchema);
      if (!v(args)) return err(`arguments invalides : ${ajvErrors(v.errors)}`);
      const rr = resolveRefs(principal, args);
      if (rr.error) return err(rr.error);
      const started = Date.now();
      let out;
      try { out = scrub(await callCore(principal, name, rr.args, { refPaths: rr.paths }), rr.values); } catch (e) { log.error({ err: e.message, tool: name }, 'Outil cœur en erreur'); out = err('erreur interne'); }
      if (!core.readOnly) audit(principal, 'core.mcp.audit', 'info', {}, { tool: name, destructive: core.destructive, outcome: out?.isError ? 'error' : 'ok', durationMs: Date.now() - started, argKeys: Object.keys(args) });
      return out;
    }

    const tool = T().tools.get(name);
    if (!tool || !reachable(principal, tool)) return { found: false };
    if (principal.readOnly && !tool.readOnly) {
      audit(principal, 'core.mcp.denied', 'warning', { moduleId: tool.moduleId }, { tool: name, reason: 'key_read_only' });
      return err('cette clé API est en lecture seule : outil refusé');
    }

    const validate = validators.get(name);
    args = argsFor(tool, args);
    args = await withDefaultInstance(principal, tool, args);
    const bErr = batchError(tool, args);
    if (bErr) return err(bErr);
    if (Array.isArray(args?.instanceIds)) {
      // Groupe : forme et jetons validés une fois (sans instance), puis un appel complet par instance.
      const { instanceIds, ...single } = args;
      if (!validate({ ...single, instanceId: 'x' })) return err(`arguments invalides : ${ajvErrors(validate.errors)}`);
      return callBatch(principal, name, tool, args, { signal });
    }
    if (!validate(args)) return err(`arguments invalides : ${ajvErrors(validate.errors)}`);
    const rr = resolveRefs(principal, args);
    if (rr.error) return err(rr.error);
    let { instanceId, ...rest } = rr.args;
    if (instanceId !== undefined && ownsInstanceId(tool)) rest = { ...rest, instanceId: await resolveInstanceRef(principal, instanceId, tool.moduleId) };
    if (!instanceId && tool.singleton && !tool.noInstance) instanceId = (await service.list({ moduleId: tool.moduleId })).find((i) => seesInstance(principal, i))?.id;
    let instance = tool.noInstance ? null : await instanceFor(principal, instanceId, tool.moduleId);
    if (!tool.noInstance && !instance) {
      const id = await resolveInstanceRef(principal, instanceId, tool.moduleId);
      if (id !== instanceId) instance = await instanceFor(principal, id, tool.moduleId);
    }
    if (!tool.noInstance) {
      if (!instance) return err(`instance introuvable pour le module ${tool.moduleId} : ${String(instanceId).slice(0, 80)}${await instanceHint(principal, tool.moduleId)}`);
      if (!instance.enabled) return err('instance désactivée');
    }
    if (tool.entry.status !== 'loaded') return err('module indisponible');
    if (instance) {
      const refusal = await guardRefusal(principal, name, String(instance.id));
      if (refusal) {
        audit(principal, 'core.mcp.denied', 'warning', { moduleId: tool.moduleId, instanceId: instance.id }, { tool: name, reason: 'guarded' });
        return err(refusal);
      }
    }
    let routedTo = null;
    if (tool.noInstance && tool.satelliteRoute) {
      const route = await satelliteOf(principal, tool, rest);
      if (route?.error) return err(route.error);
      routedTo = route?.satId ?? null;
    }

    const started = Date.now();
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    // Appel au nom d'un utilisateur non admin : les outils qui agrègent plusieurs instances se limitent à celles-ci.
    const visibleInstanceIds = principal.userId && principal.role !== 'admin'
      ? (await service.list({})).filter((i) => seesInstance(principal, i)).map((i) => String(i.id))
      : null;
    const timeoutMs = Math.max(config.mcpToolTimeoutMs, tool.timeoutMs);
    let timer; let onCancel; let outcome = 'ok'; let result;
    try {
      if (signal?.aborted) throw new Error('appel annulé');
      result = await Promise.race([
        invoke(tool.entry, tool.handler, rest, { instance, satelliteId: routedTo, signal: ac.signal, timeoutMs, principal: { modules: principal.modules, readOnly: principal.readOnly === true, role: principal.role ?? null, ...(principal.userId ? { userId: principal.userId } : {}), ...(visibleInstanceIds ? { visibleInstanceIds } : {}) } }),
        new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error(`délai dépassé (${timeoutMs} ms)`)); }, timeoutMs); }),
        new Promise((_, rej) => { onCancel = () => rej(new Error('appel annulé')); signal?.addEventListener('abort', onCancel, { once: true }); }),
      ]);
    } catch (e) {
      if (e.message === NOTHING_TO_DO) result = nothing();
      else {
        outcome = 'error';
        log.error({ err: e.message, tool: name, instance: instance?.id ?? null }, 'Outil MCP en erreur');
        result = e;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (onCancel) signal?.removeEventListener('abort', onCancel);
    }
    // Audit de tout outil non strictement en lecture seule.
    if (!tool.readOnly) {
      audit(principal, 'core.mcp.audit', 'info', { moduleId: tool.moduleId, instanceId: instance?.id ?? null }, { tool: name, destructive: tool.destructive, outcome, durationMs: Date.now() - started, argKeys: Object.keys(rest) });
    }
    const out = scrub(outcome === 'ok' ? res(result) : err(result.message), rr.values);
    out.durationMs = Date.now() - started;
    return out;
  }

  return {
    listTools, describeTools, callTool, precheck, instanceFor, audit, invoke, addGuard,
    resources: () => T().resources,
    visibleResources: (principal) => T().resources.filter((r) => canAccessModule(principal, r.moduleId)),
  };
}
