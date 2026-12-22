// Document OpenAPI 3.1 généré depuis les endpoints déclarés : aucune information de connexion, aucun secret, aucun nom d'hôte.
const OP_TAG = { list: 'Lecture', get: 'Lecture', insert: 'Écriture', update: 'Écriture', delete: 'Écriture' };

export function buildOpenApi(cfg, { title = 'API', version = '1.0.0', lang = 'fr' } = {}) {
  const tableOf = (name) => cfg.apiDb.tables.find((t) => t.name === name);
  const paths = {};
  const schemas = {};
  for (const ep of cfg.apiEndpoints) {
    const t = tableOf(ep.table);
    const cols = ep.fields ? ep.fields.split(',').map((s) => s.trim()) : t.columns;
    const rowName = `Row_${ep.table.replace(/[^A-Za-z0-9_]/g, '_')}`;
    schemas[rowName] ??= { type: 'object', properties: Object.fromEntries(t.columns.map((c) => [c, {}])) };
    const path = `${cfg.apiPrefix}${ep.path}`.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}');
    const parameters = ep.vars.map((v) => ({ name: v, in: 'path', required: true, schema: { type: 'string' } }));
    const queryParams = new Set();
    for (const m of ep.where.matchAll(/:q\.([A-Za-z_][A-Za-z0-9_-]*)/g)) queryParams.add(m[1]);
    for (const q of queryParams) parameters.push({ name: q, in: 'query', required: !(q in ep.defaults), schema: { type: 'string' } });
    if (ep.op === 'list') {
      parameters.push({ name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 }, description: lang === 'fr' ? 'Rang du premier enregistrement (0 = le premier).' : 'Rank of the first record (0 = the first).' });
      parameters.push({ name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: ep.maxLimit, default: Math.min(ep.maxLimit, 100) } });
    }
    const row = { $ref: `#/components/schemas/${rowName}` };
    const responses = { 401: { description: 'Unauthorized' }, 400: { description: 'Bad request' }, 502: { description: 'Database error' } };
    let requestBody;
    if (ep.op === 'list') responses[200] = { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'array', items: row }, meta: { type: 'object', properties: { offset: { type: 'integer' }, limit: { type: 'integer' }, count: { type: 'integer' } } } } } } } };
    else if (ep.op === 'get') { responses[200] = { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { data: row } } } } }; responses[404] = { description: 'Not found' }; }
    else {
      if (ep.op === 'insert') responses[201] = { description: 'Created', content: { 'application/json': { schema: { type: 'object', properties: { data: row } } } } };
      else { responses[200] = { description: 'OK', content: { 'application/json': { schema: { type: 'object' } } } }; responses[404] = { description: 'Not found' }; }
      if (ep.op !== 'delete') requestBody = { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, properties: Object.fromEntries(ep.body.map((c) => [c, {}])) } } } };
    }
    void cols;
    (paths[path] ??= {})[ep.method.toLowerCase()] = { operationId: ep.id, summary: ep.summary || undefined, tags: [OP_TAG[ep.op]], parameters, ...(requestBody ? { requestBody } : {}), responses };
  }
  const securitySchemes = {};
  if (cfg.authBasic) securitySchemes.basic = { type: 'http', scheme: 'basic' };
  if (cfg.authToken) securitySchemes.bearer = { type: 'http', scheme: 'bearer' };
  return {
    openapi: '3.1.0', info: { title, version }, paths,
    components: { schemas, securitySchemes },
    ...(Object.keys(securitySchemes).length ? { security: Object.keys(securitySchemes).map((k) => ({ [k]: [] })) } : {}),
  };
}
