// Définitions des formulaires (ACME, HAProxy, Nginx) : champs, colonnes de liste. Les libellés sont des clés i18n
// (`fields.<clé>` / `opt.<valeur>`) : aucun texte en dur ici. Les clés et valeurs reflètent les `spec` du backend.
export type Values = Record<string, unknown>;
export interface Lk { uuid: string; name: string }
export type Lookups = Record<string, unknown>;
export type FieldType = 'text' | 'number' | 'select' | 'multiselect' | 'tags' | 'switch' | 'password';
export interface Field {
  key: string; type: FieldType; req?: boolean; def?: unknown;
  options?: string[]; lookup?: string; optionsFrom?: string; // liste statique, liste `{uuid,name}` ou liste de chaînes issues des lookups
  blank?: boolean; min?: number; max?: number; hint?: boolean; showIf?: (v: Values) => boolean;
}
export type FieldsOf = Field[] | ((lk: Lookups, v: Values) => Field[]);
export interface Col { key: string; lookup?: string; mono?: boolean; render?: 'bool' | 'list' }

export const lkList = (lk: Lookups | null | undefined, key?: string): Lk[] => (key && Array.isArray(lk?.[key]) ? (lk![key] as Lk[]) : []);
export const strList = (lk: Lookups | null | undefined, key?: string): string[] => (key && Array.isArray(lk?.[key]) ? (lk![key] as string[]) : []);

const sw = (key: string, o: Partial<Field> = {}): Field => ({ key, type: 'switch', ...o });
const tx = (key: string, o: Partial<Field> = {}): Field => ({ key, type: 'text', ...o });
const num = (key: string, min: number, max: number, o: Partial<Field> = {}): Field => ({ key, type: 'number', min, max, ...o });
const sel = (key: string, options: string[], o: Partial<Field> = {}): Field => ({ key, type: 'select', options, ...o });
const lsel = (key: string, lookup: string, o: Partial<Field> = {}): Field => ({ key, type: 'select', lookup, ...o });
const multi = (key: string, lookup: string, o: Partial<Field> = {}): Field => ({ key, type: 'multiselect', lookup, ...o });
const tags = (key: string, o: Partial<Field> = {}): Field => ({ key, type: 'tags', ...o });
const pw = (key: string, o: Partial<Field> = {}): Field => ({ key, type: 'password', ...o });
const en = sw('enabled', { def: true });

export const CA_LIST = ['letsencrypt', 'letsencrypt_test', 'zerossl', 'buypass', 'buypass_test'];
export const ALGORITHMS = ['roundrobin', 'leastconn', 'source', 'uri', 'static-rr', 'random'];
export const ACL_EXPRESSIONS = ['hdr', 'hdr_beg', 'hdr_end', 'hdr_sub', 'hdr_reg', 'path', 'path_beg', 'path_end', 'path_sub', 'path_reg', 'path_dir', 'src'];
export const ACTION_TYPES = ['configd_restart_gui', 'configd_restart_haproxy', 'configd_restart_nginx', 'upload_sftp', 'remote_ssh', 'configd_restart_squid'];
export const KEY_LENGTHS = ['2048', '4096', 'ec-256', 'ec-384'];

export const FIELDS: Record<string, FieldsOf> = {
  'acme/certificates': [
    tx('commonName', { req: true, hint: true }), tags('altNames'), tx('description'),
    lsel('account', 'accounts', { req: true }), lsel('validationMethod', 'validations', { req: true }),
    sel('keyLength', KEY_LENGTHS, { def: '4096' }), sw('ocsp'), multi('restartActions', 'actions'),
    sw('autoRenewal', { def: true }), num('renewInterval', 1, 365, { def: 60 }), en,
  ],
  'acme/accounts': [tx('name', { req: true }), tx('description'), tx('email', { req: true }), sel('ca', CA_LIST, { def: 'letsencrypt' }), pw('eab_kid'), pw('eab_hmac'), en],
  'acme/validations': (lk, v) => {
    const provider = (Array.isArray(lk.dnsProviders) ? (lk.dnsProviders as { id: string; fields: { key: string; secret?: boolean }[] }[]) : []).find((p) => p.id === v.dns_service);
    return [
      tx('name', { req: true }), tx('description'), sel('method', ['http01', 'dns01', 'tlsalpn01'], { req: true, def: 'dns01' }),
      sel('http_service', ['opnsense', 'haproxy'], { blank: true, showIf: (x) => x.method === 'http01' }),
      sw('http_opn_autodiscovery', { showIf: (x) => x.method === 'http01' }), tx('http_opn_interface', { showIf: (x) => x.method === 'http01' }),
      sel('dns_service', (Array.isArray(lk.dnsProviders) ? (lk.dnsProviders as { id: string }[]) : []).map((p) => p.id), { blank: true, req: v.method === 'dns01', showIf: (x) => x.method === 'dns01' }),
      ...(provider ? provider.fields.map((fl) => (fl.secret ? pw(fl.key) : tx(fl.key))) : []),
      num('dns_sleep', 0, 3600, { showIf: (x) => x.method === 'dns01' }), en,
    ];
  },
  'acme/automations': [
    tx('name', { req: true }), tx('description'), sel('type', ACTION_TYPES, { req: true }),
    tx('command', { showIf: (x) => x.type === 'remote_ssh' }), tx('parameters', { showIf: (x) => x.type === 'remote_ssh' }),
    tx('sftp_host', { showIf: (x) => x.type === 'upload_sftp' }), num('sftp_port', 1, 65535, { showIf: (x) => x.type === 'upload_sftp' }),
    tx('sftp_user', { showIf: (x) => x.type === 'upload_sftp' }), tx('sftp_remote_path', { showIf: (x) => x.type === 'upload_sftp' }), en,
  ],
  'haproxy/servers': [
    tx('name', { req: true }), tx('description'), tx('address', { req: true }), num('port', 1, 65535, { req: true, def: 80 }),
    sel('mode', ['active', 'backup', 'disabled'], { def: 'active' }), num('weight', 0, 256),
    sw('ssl'), sw('sslVerify', { showIf: (x) => x.ssl === true }), tx('sslSNI', { showIf: (x) => x.ssl === true }), en,
  ],
  'haproxy/healthchecks': [
    tx('name', { req: true }), tx('description'), sel('type', ['tcp', 'http', 'ssl', 'smtp', 'mysql', 'pgsql', 'redis', 'ldap', 'agent'], { req: true, def: 'tcp' }),
    tx('interval', { hint: true }), num('checkport', 1, 65535),
    sel('http_method', ['get', 'head', 'options'], { blank: true, showIf: (x) => x.type === 'http' }), tx('http_uri', { showIf: (x) => x.type === 'http' }),
    tx('http_version', { showIf: (x) => x.type === 'http' }), tx('http_host', { showIf: (x) => x.type === 'http' }),
    tx('http_expect', { hint: true, showIf: (x) => x.type === 'http' }), sw('force_ssl', { showIf: (x) => x.type === 'http' }),
  ],
  'haproxy/backends': [
    tx('name', { req: true }), tx('description'), sel('mode', ['http', 'tcp'], { def: 'http' }),
    sel('algorithm', ALGORITHMS, { def: 'roundrobin' }),
    multi('linkedServers', 'servers'), sw('healthCheckEnabled'), lsel('healthCheck', 'healthchecks', { blank: true, showIf: (x) => x.healthCheckEnabled === true }),
    sel('persistence', ['sticky', 'stick_table'], { blank: true }), sel('persistence_cookiemode', ['piggyback', 'insert'], { blank: true, showIf: (x) => x.persistence === 'sticky' }),
    tx('persistence_cookiename', { showIf: (x) => x.persistence === 'sticky' }), sw('forwardFor'), sw('http2Enabled'), en,
  ],
  'haproxy/acls': [
    tx('name', { req: true }), tx('description'), sel('expression', ACL_EXPRESSIONS, { req: true, def: 'hdr' }),
    tx('value', { req: true, hint: true }), sw('negate'), sw('caseSensitive'),
  ],
  'haproxy/rules': [
    tx('name', { req: true }), tx('description'), sel('testType', ['if', 'unless'], { def: 'if' }), multi('linkedAcls', 'acls'), sel('operator', ['and', 'or'], { def: 'and' }),
    sel('type', ['use_backend', 'http-request_redirect'], { req: true, def: 'use_backend' }),
    lsel('useBackend', 'backends', { blank: true, showIf: (x) => x.type === 'use_backend' }), tx('http_request_redirect', { hint: true, showIf: (x) => x.type === 'http-request_redirect' }),
  ],
  'haproxy/frontends': [
    tx('name', { req: true }), tx('description'), tags('bind', { req: true, def: ['0.0.0.0:443'], hint: true }), sel('mode', ['http', 'tcp', 'ssl'], { def: 'http' }),
    lsel('defaultBackend', 'backends', { blank: true }),
    sw('ssl_enabled'), multi('ssl_certificates', 'certificates', { showIf: (x) => x.ssl_enabled === true }), lsel('ssl_default_certificate', 'certificates', { blank: true, showIf: (x) => x.ssl_enabled === true }),
    sw('ssl_hstsEnabled', { showIf: (x) => x.ssl_enabled === true }), num('ssl_hstsMaxAge', 0, 63072000, { def: 31536000, showIf: (x) => x.ssl_enabled === true && x.ssl_hstsEnabled === true }),
    sw('http2Enabled'), multi('linkedActions', 'actions'), en,
  ],
  'nginx/servers': [
    tx('description'), tags('servername', { req: true }), tags('listen_http_address', { def: ['80'] }), tags('listen_https_address', { def: [] }),
    lsel('certificate', 'certificates', { blank: true }), sw('https_only'), multi('locations', 'locations'),
  ],
  'nginx/locations': [
    tx('description', { req: true }), tx('urlpattern', { req: true, def: '/', hint: true }), sel('matchtype', ['prefix', 'exact', 'regex', 'regex_ci', 'prefix_priority'], { def: 'prefix' }),
    lsel('upstream', 'upstreams', { blank: true }), sw('websocket'), tx('client_max_body_size', { hint: true }), tx('proxy_read_timeout', { hint: true }), tx('proxy_send_timeout', { hint: true }),
  ],
  'nginx/upstreams': [
    tx('description', { req: true }), multi('serverentries', 'upstreamServers', { req: true }), sel('load_balancing_algorithm', ['roundrobin', 'ip_hash', 'least_conn'], { def: 'roundrobin' }),
  ],
  'nginx/upstream-servers': [
    tx('description'), tx('address', { req: true }), num('port', 1, 65535, { req: true, def: 80 }), num('weight', 0, 1000), num('max_fails', 0, 1000), num('fail_timeout', 1, 86400),
  ],
};

/** Colonnes des listes (clé de la ligne normalisée par le backend). */
export const COLS: Record<string, Col[]> = {
  'acme/accounts': [{ key: 'name' }, { key: 'ca' }, { key: 'email' }, { key: 'enabled', render: 'bool' }],
  'acme/validations': [{ key: 'name' }, { key: 'method' }, { key: 'dnsService' }, { key: 'enabled', render: 'bool' }],
  'acme/automations': [{ key: 'name' }, { key: 'type' }, { key: 'enabled', render: 'bool' }],
  'haproxy/servers': [{ key: 'name' }, { key: 'address', mono: true }, { key: 'port' }, { key: 'weight' }, { key: 'mode' }, { key: 'health' }],
  'haproxy/healthchecks': [{ key: 'name' }, { key: 'type' }, { key: 'interval' }, { key: 'description' }],
  'haproxy/backends': [{ key: 'name' }, { key: 'algorithm' }, { key: 'healthCheck', lookup: 'healthchecks' }, { key: 'servers', lookup: 'servers', render: 'list' }],
  'haproxy/acls': [{ key: 'name' }, { key: 'expression' }, { key: 'negate', render: 'bool' }, { key: 'description' }],
  'haproxy/rules': [{ key: 'name' }, { key: 'type' }, { key: 'testType' }, { key: 'description' }],
  'haproxy/frontends': [{ key: 'name' }, { key: 'bind', render: 'list', mono: true }, { key: 'mode' }, { key: 'certificates', render: 'list' }, { key: 'acls', render: 'list', lookup: 'actions' }],
  'nginx/servers': [{ key: 'serverNames', render: 'list' }, { key: 'listenHttp', render: 'list', mono: true }, { key: 'listenHttps', render: 'list', mono: true }, { key: 'certificate' }, { key: 'forceHttps', render: 'bool' }],
  'nginx/locations': [{ key: 'path', mono: true }, { key: 'upstream', lookup: 'upstreams' }, { key: 'websocket', render: 'bool' }, { key: 'description' }],
  'nginx/upstreams': [{ key: 'name' }, { key: 'servers', render: 'list', lookup: 'upstreamServers' }],
  'nginx/upstream-servers': [{ key: 'address', mono: true }, { key: 'port' }, { key: 'priority' }, { key: 'description' }],
};
