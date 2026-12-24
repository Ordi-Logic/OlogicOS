// Vérification d'une recette personnalisée, à l'enregistrement ET au lancement. Le schéma (forme) est vérifié par le cœur ; ici, la
// cohérence et les garde-fous : une recette ne doit jamais faire sortir un identifiant de machine ni un secret généré en clair.
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const KNOWN = /^\s*(?:(param|secret|ssh)\.([A-Za-z][A-Za-z0-9]*)|(host|name))\s*$/;
const SSH_KEYS = new Set(['host', 'port', 'username', 'password', 'privateKey', 'passphrase', 'authType', 'hostKeySha256']);
const SSH_SECRET = new Set(['password', 'privateKey', 'passphrase']);
const SENSITIVE = /(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|CREDENTIAL)/i;

function* strings(value, path = []) {
  if (typeof value === 'string') yield [path, value];
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) yield* strings(v, [...path, k]);
}
const refsOf = (s) => [...s.matchAll(PLACEHOLDER)].map((m) => { const k = KNOWN.exec(m[1]); return k ? { kind: k[1] ?? k[3], key: k[2] ?? null } : { kind: null, key: m[1].trim().slice(0, 40) }; });
const isSecretRef = (r) => r.kind === 'secret' || (r.kind === 'ssh' && SSH_SECRET.has(r.key));

/**
 * `target` : module lié chargé ({ fields }) ou `null` (absent : aucune instance ne sera créée, ses champs ne sont pas vérifiables).
 * Retourne { errors, warnings } : [{ path, code, detail }].
 */
export function checkRecipe(recipe, { moduleId = null, target = null } = {}) {
  const errors = []; const warnings = [];
  const bad = (path, code, detail = null) => errors.push({ path, code, detail });
  const params = new Map((recipe.params ?? []).map((p) => [p.key, p]));
  const secrets = new Set((recipe.generated ?? []).map((g) => g.key));
  if (params.size !== (recipe.params ?? []).length || secrets.size !== (recipe.generated ?? []).length) bad('params', 'duplicate_key');

  for (const [i, p] of (recipe.params ?? []).entries()) {
    const at = `params/${i}`;
    if (p.type === 'select' && !p.options?.length) bad(at, 'select_without_options', p.key);
    if (p.type === 'select' && p.default !== undefined && p.options?.length && !p.options.includes(String(p.default))) bad(at, 'default_not_in_options', p.key);
    if (p.consent && p.type !== 'boolean') bad(at, 'consent_not_boolean', p.key);
    if (p.pattern) try { RegExp(p.pattern); } catch { bad(at, 'invalid_pattern', p.key); }
  }

  const inMap = (path) => path[0] === 'instanceMap' || path[1] === 'instanceMap';
  for (const [path, s] of strings(recipe)) {
    // Libellés affichés, pas des gabarits.
    if (['label', 'consent', 'manual'].some((k) => path.includes(k)) || path.join('/') === 'compose/yaml') continue;
    const at = path.join('/');
    for (const r of refsOf(s)) {
      if (r.kind === null) bad(at, 'unknown_placeholder', r.key);
      else if (r.kind === 'param' && !params.has(r.key)) bad(at, 'unknown_param', r.key);
      else if (r.kind === 'secret' && !secrets.has(r.key)) bad(at, 'unknown_secret', r.key);
      else if (r.kind === 'ssh' && !SSH_KEYS.has(r.key)) bad(at, 'unknown_placeholder', `ssh.${r.key}`);
      else if (r.kind === 'ssh' && SSH_SECRET.has(r.key) && !inMap(path)) bad(at, 'ssh_secret_forbidden', `ssh.${r.key}`);
      else if (isSecretRef(r) && ['url', 'username'].includes(path[0])) bad(at, 'secret_forbidden', r.key);
    }
  }
  if (/\{\{/.test(recipe.compose?.yaml ?? '')) bad('compose/yaml', 'placeholder_in_yaml');

  // Clés de port : elles désignent un paramètre numérique.
  const portKey = (key, at) => { if (key !== undefined && params.get(key)?.type !== 'number') bad(at, 'port_param_required', key); };
  (recipe.docker?.ports ?? []).forEach((p, i) => portKey(p.key, `docker/ports/${i}`));
  (recipe.windows?.openPorts ?? []).forEach((k, i) => portKey(k, `windows/openPorts/${i}`));
  (recipe.postDeploy ?? []).forEach((s, i) => portKey(s.portKey, `postDeploy/${i}`));
  for (const m of ['docker', 'compose', 'native', 'windows']) portKey(recipe[m]?.ready?.portKey, `${m}/ready`);
  const tag = refsOf(recipe.docker?.tag ?? '')[0];
  if (tag?.kind === 'param' && params.has(tag.key) && params.get(tag.key).type !== 'select') bad('docker/tag', 'tag_param_select', tag.key);

  for (const [where, env] of [['docker/env', recipe.docker?.env], ['compose/env', recipe.compose?.env]]) {
    for (const [k, v] of Object.entries(env ?? {})) if (SENSITIVE.test(k) && v && !refsOf(v).length) warnings.push({ path: `${where}/${k}`, code: 'plain_secret', detail: k });
  }

  const maps = [['instanceMap', recipe.instanceMap], ...['native', 'windows'].map((m) => [`${m}/instanceMap`, recipe[m]?.instanceMap])].filter(([, m]) => m);
  if (maps.length && !moduleId) bad('instanceMap', 'instance_without_module');
  if (target && moduleId) {
    if (!recipe.instanceMap && !target.singleton) warnings.push({ path: 'instanceMap', code: 'no_instance', detail: null });
    const fields = new Map(target.fields.map((f) => [f.key, f]));
    for (const [at, map] of maps) {
      for (const [k, v] of Object.entries(map)) {
        const f = fields.get(k);
        if (!f) bad(`${at}/${k}`, 'unknown_field', k);
        else if (!f.secret && typeof v === 'string' && refsOf(v).some(isSecretRef)) bad(`${at}/${k}`, 'secret_in_public_field', k);
      }
    }
    if (recipe.instanceMap) {
      for (const f of target.fields) {
        if (!f.required || f.default !== null || f.key in recipe.instanceMap || (f.secret && recipe.draft === true)) continue;
        if (!['native', 'windows'].some((m) => recipe[m]?.instanceMap && f.key in recipe[m].instanceMap)) bad('instanceMap', 'missing_field', f.key);
      }
    }
  }
  return { errors, warnings };
}
