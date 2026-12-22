// Plan d'installation (pur, testable) : validation de la topologie et génération des scripts sh par composant.
// Aucune valeur n'est interpolée sans validation stricte ou citation shell ; les secrets (s3.json) ne circulent que par stdin.
import { SwError, REPL_RE } from './config.js';

const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
export const ROLES = ['server', 'master', 'volume', 'filer', 's3'];
export const PORTS = { server: [9333, 8080, 8888, 8333], master: [9333], volume: [8080], filer: [8888], s3: [8333] };
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const VERSION_RE = /^(latest|[0-9]{1,2}\.[0-9]{1,3})$/;
const DIR_RE = /^\/[A-Za-z0-9_./-]{1,100}$/;

/** Valide et normalise la demande. `hosts` : id de cible → hôte (nom/IP) résolu côté serveur. */
export function normalizeSpec(spec, hosts, store = null) {
  const version = spec.version ?? 'latest';
  const replication = spec.replication ?? '000';
  const volumeSizeLimitMB = Number.isInteger(spec.volumeSizeLimitMB) ? spec.volumeSizeLimitMB : 1000;
  if (!VERSION_RE.test(version) || !REPL_RE.test(replication) || volumeSizeLimitMB < 100 || volumeSizeLimitMB > 30000) throw new SwError('INVALID_INPUT', 400);
  const comps = (spec.components ?? []).map((c) => ({
    role: c.role, target: String(c.target ?? ''), method: c.method,
    dataDir: c.dataDir ?? `/var/lib/seaweedfs/${c.role}`, maxVolumes: Number.isInteger(c.maxVolumes) ? c.maxVolumes : 100,
  }));
  if (!comps.length || comps.length > 12) throw new SwError('INVALID_INPUT', 400);
  const seen = new Set();
  for (const c of comps) {
    const host = hosts[c.target];
    if (!ROLES.includes(c.role) || !['docker', 'native'].includes(c.method) || !DIR_RE.test(c.dataDir) || c.dataDir.includes('..') || c.maxVolumes < 1 || c.maxVolumes > 10000) throw new SwError('INVALID_INPUT', 400);
    if (!host || !HOST_RE.test(host)) throw new SwError('NO_SSH_TARGET', 409);
    c.host = host;
    const key = `${c.target}|${c.role}`;
    if (seen.has(key)) throw new SwError('DUPLICATE_COMPONENT', 400);
    seen.add(key);
  }
  const of = (r) => comps.filter((c) => c.role === r);
  if (of('server').length) {
    if (comps.length !== 1) throw new SwError('SERVER_ALONE', 400);
  } else {
    if (![1, 3, 5].includes(of('master').length)) throw new SwError('MASTER_COUNT', 400);
    if (!of('volume').length) throw new SwError('NEED_VOLUME', 400);
    if (of('s3').length && !of('filer').length) throw new SwError('S3_NEEDS_FILER', 400);
    if (of('filer').length > 1 && !store) throw new SwError('FILER_STORE_REQUIRED', 400);
  }
  if (store && !of('filer').length && !of('server').length) throw new SwError('STORE_NEEDS_FILER', 400);
  if (store) assertStore(store);
  return { version, replication, volumeSizeLimitMB, comps, store };
}

const DB_RE = /^[A-Za-z0-9_-]{1,63}$/;
const SSL_RE = /^(disable|require|verify-ca|verify-full)$/;
const NO_CTRL = /^[^\u0000-\u001f\u007f]*$/;
const tomlStr = (v) => { const x = String(v ?? ''); if (!NO_CTRL.test(x) || x.length > 2000) throw new SwError('INVALID_INPUT', 400); return `"${x.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`; };

/** Magasin de métadonnées du filer résolu côté serveur : { engine: 'postgres'|'mongodb', database, … identifiants }. */
function assertStore(st) {
  if (!DB_RE.test(String(st.database ?? ''))) throw new SwError('INVALID_INPUT', 400);
  if (st.engine === 'postgres') {
    if (!HOST_RE.test(String(st.host ?? '')) || !Number.isInteger(st.port) || st.port < 1 || st.port > 65535 || !st.username) throw new SwError('INVALID_INPUT', 400);
  } else if (st.engine === 'mongodb') {
    if (!/^mongodb(\+srv)?:\/\//.test(String(st.uri ?? ''))) throw new SwError('INVALID_INPUT', 400);
  } else throw new SwError('INVALID_INPUT', 400);
}

/** Contenu de filer.toml pour un magasin externe (secret : n'est écrit que sur la cible, jamais journalisé). Un seul magasin activé. */
export function filerToml(st) {
  assertStore(st);
  if (st.engine === 'mongodb') return `[leveldb2]\nenabled = false\n\n[mongodb]\nenabled = true\nuri = ${tomlStr(st.uri)}\ndatabase = ${tomlStr(st.database)}\n`;
  // `prefer`/`allow` (non gérés par le pilote) deviennent `require` : échec visible plutôt qu'un repli silencieux sans TLS.
  const ssl = SSL_RE.test(String(st.sslMode)) ? st.sslMode : 'require';
  return `[leveldb2]\nenabled = false\n\n[postgres2]\nenabled = true\ncreateTable = \"\"\"\n  CREATE TABLE IF NOT EXISTS "%s" (\n    dirhash   BIGINT,\n    name      VARCHAR(65535),\n    directory VARCHAR(65535),\n    meta      bytea,\n    PRIMARY KEY (dirhash, name)\n  );\n\"\"\"\nhostname = ${tomlStr(st.host)}\nport = ${st.port}\nusername = ${tomlStr(st.username)}\npassword = ${tomlStr(st.password)}\ndatabase = ${tomlStr(st.database)}\nsslmode = ${tomlStr(ssl)}\nconnection_max_idle = 5\nconnection_max_open = 20\nconnection_max_lifetime_seconds = 600\n`;
}
export const needsFilerToml = (c, spec) => !!spec.store && (c.role === 'filer' || c.role === 'server');

/** Adresses utiles de la topologie. */
export function endpoints(spec) {
  const first = (r) => spec.comps.find((c) => c.role === r);
  const single = first('server');
  const master = single ?? first('master');
  const filer = single ?? first('filer');
  const s3 = single ?? first('s3');
  const masters = single ? [single] : spec.comps.filter((c) => c.role === 'master');
  return {
    masterUrl: `http://${master.host}:9333`,
    filerUrl: filer ? `http://${filer.host}:8888` : null,
    s3Endpoint: s3 ? `http://${s3.host}:8333` : null,
    masterList: masters.map((m) => `${m.host}:9333`).join(','),
    filerAddr: filer ? `${filer.host}:8888` : null,
    filerUrls: single ? [`http://${single.host}:8888`] : spec.comps.filter((c) => c.role === 'filer').map((c) => `http://${c.host}:8888`),
    s3Endpoints: single ? [`http://${single.host}:8333`] : spec.comps.filter((c) => c.role === 's3').map((c) => `http://${c.host}:8333`),
    shellHost: master,
  };
}

/** Arguments `weed` d'un composant. */
export function weedArgs(c, spec, ep) {
  const common = [`-ip=${c.host}`];
  const mc = [`-volumeSizeLimitMB=${spec.volumeSizeLimitMB}`, `-defaultReplication=${spec.replication}`];
  switch (c.role) {
    case 'server': return ['server', ...common, '-ip.bind=0.0.0.0', '-dir=/data', `-volume.max=${c.maxVolumes}`, ...mc.map((a) => a.replace('-', '-master.')), '-filer', '-s3', '-s3.config=/etc/seaweedfs/s3.json'];
    case 'master': return ['master', ...common, '-ip.bind=0.0.0.0', '-mdir=/data', `-peers=${ep.masterList}`, ...mc];
    case 'volume': return ['volume', ...common, '-ip.bind=0.0.0.0', '-dir=/data', `-max=${c.maxVolumes}`, `-mserver=${ep.masterList}`];
    case 'filer': return ['filer', ...common, '-ip.bind=0.0.0.0', `-master=${ep.masterList}`];
    default: {
      // Passerelle S3 : le filer de la même machine s'il existe, sinon le premier de la topologie.
      const near = spec.comps.find((x) => x.role === 'filer' && x.target === c.target);
      return ['s3', '-ip.bind=0.0.0.0', `-filer=${near ? `${near.host}:8888` : ep.filerAddr}`, '-config=/etc/seaweedfs/s3.json'];
    }
  }
}

export const needsS3Config = (c) => c.role === 's3' || c.role === 'server';
export const containerName = (c) => `seaweedfs-${c.role}`;
export const s3ConfigJson = (key) => JSON.stringify({ identities: [{ name: 'admin', credentials: [{ accessKey: key.accessKey, secretKey: key.secretKey }], actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'] }] }, null, 2);

const downloadUrl = (v) => (v === 'latest' ? 'https://github.com/seaweedfs/seaweedfs/releases/latest/download' : `https://github.com/seaweedfs/seaweedfs/releases/download/${v}`);

/** Script sh (exécuté en root) installant UN composant. Codes de sortie : 21 root, 22 docker absent, 23 déjà installé, 24 port occupé, 25 arch, 26 systemd absent, 27 curl absent. */
export function buildScript(c, spec, ep, key) {
  const ports = PORTS[c.role];
  const lines = [
    'set -e',
    '[ "$(id -u)" = 0 ] || exit 21',
    ...ports.map((p) => `if command -v ss >/dev/null 2>&1 && ss -ltn | grep -q ':${p} '; then exit 24; fi`),
    `mkdir -p ${q(c.dataDir)}`,
  ];
  if (needsS3Config(c)) lines.push('mkdir -p /etc/seaweedfs', '(umask 077; cat > /etc/seaweedfs/s3.json <<\'EOF_SW_S3\'', s3ConfigJson(key), 'EOF_SW_S3', ')', 'chmod 644 /etc/seaweedfs/s3.json');
  const args = weedArgs(c, spec, ep);
  const name = containerName(c);
  const toml = needsFilerToml(c, spec) ? filerToml(spec.store) : null;
  const writeToml = (mode) => ['mkdir -p /etc/seaweedfs', `(umask 077; cat > /etc/seaweedfs/filer.toml <<'EOF_SW_FILER'`, toml.trimEnd(), 'EOF_SW_FILER', ')', ...mode];
  if (c.method === 'docker') {
    if (toml) lines.push(...writeToml(['chmod 600 /etc/seaweedfs/filer.toml']));
    lines.push('command -v docker >/dev/null 2>&1 || exit 22',
      `if docker ps -a --format '{{.Names}}' | grep -qx ${q(name)}; then exit 23; fi`,
      `docker run -d --name ${q(name)} --restart unless-stopped --network host${toml ? ' --user 0:0' : ''} -v ${q(c.dataDir)}:/data -v /etc/seaweedfs:/etc/seaweedfs:ro ${q(`chrislusf/seaweedfs:${spec.version}`)} ${args.map(q).join(' ')} >/dev/null`);
  } else {
    const nargs = args.map((x) => x.replace('=/data', `=${c.dataDir}`)).map((x) => (/^[A-Za-z0-9_.,:=/@%+-]+$/.test(x) ? x : q(x)));
    const unit = `[Unit]\nDescription=SeaweedFS ${c.role}\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nUser=seaweedfs\nExecStart=/usr/local/bin/weed ${nargs.join(' ')}\nRestart=always\nRestartSec=3\nLimitNOFILE=65536\n\n[Install]\nWantedBy=multi-user.target\n`;
    lines.push('command -v systemctl >/dev/null 2>&1 || exit 26',
      `if [ -e /etc/systemd/system/${name}.service ]; then exit 23; fi`,
      'if [ ! -x /usr/local/bin/weed ]; then',
      '  command -v curl >/dev/null 2>&1 || exit 27',
      '  case "$(uname -m)" in x86_64|amd64) A=amd64;; aarch64|arm64) A=arm64;; *) exit 25;; esac',
      '  T="$(mktemp -d)"',
      `  curl -fsSL -o "$T/weed.tgz" ${q(downloadUrl(spec.version))}"/linux_$A.tar.gz"`,
      '  tar -xzf "$T/weed.tgz" -C "$T" weed',
      '  install -m 0755 "$T/weed" /usr/local/bin/weed',
      '  rm -rf "$T"',
      'fi',
      'id seaweedfs >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin seaweedfs',
      `chown -R seaweedfs ${q(c.dataDir)}`,
      ...(toml ? writeToml(['chown root:seaweedfs /etc/seaweedfs/filer.toml', 'chmod 640 /etc/seaweedfs/filer.toml']) : []),
      `cat > /etc/systemd/system/${name}.service <<'EOF_SW_UNIT'`, unit.trimEnd(), 'EOF_SW_UNIT',
      'systemctl daemon-reload', `systemctl enable --now ${q(`${name}.service`)}`);
  }
  return `${lines.join('\n')}\n`;
}

export const EXIT_CODES = { 21: 'SUDO_REQUIRED', 22: 'DOCKER_MISSING', 23: 'ALREADY_DEPLOYED', 24: 'PORT_IN_USE', 25: 'UNSUPPORTED_ARCH', 26: 'SYSTEMD_MISSING', 27: 'CURL_MISSING' };
/** Ordre d'installation : maîtres, volumes, filer, s3. */
export const installOrder = (spec) => ['server', 'master', 'volume', 'filer', 's3'].flatMap((r) => spec.comps.filter((c) => c.role === r));
