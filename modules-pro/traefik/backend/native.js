// Cible native : binaire officiel + unité systemd sur un hôte Linux fédéré (SSH), root ou sudo sans mot de passe.
// Tout le script passe par stdin (rien de secret dans la ligne de commande) ; les contenus sont transportés en base64.
import { renderEnv } from './render.js';
import { TraefikError } from './validate.js';

export const DIR = '/etc/ologicos-traefik';
const UNIT = 'ologicos-traefik';
const EXIT = { 13: 'NO_SYSTEMD', 14: 'SUDO_REQUIRED', 15: 'DOWNLOAD_FAILED', 16: 'CHECKSUM_MISMATCH', 17: 'UNSUPPORTED_ARCH', 18: 'DIR_MISSING' };
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const put = (path, content, mode) => `echo '${b64(content)}' | base64 -d > ${path}.tmp\nchmod ${mode} ${path}.tmp\nmv -f ${path}.tmp ${path}\n`;

const unitFile = () => `[Unit]
Description=Traefik (OlogicOS)
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=-${DIR}/env
ExecStart=/usr/local/bin/ologicos-traefik --configFile=${DIR}/traefik.yml
Restart=always
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=${DIR}

[Install]
WantedBy=multi-user.target
`;

export async function run(ctx, cfg, script, { timeoutMs = 60_000 } = {}) {
  const t = await ctx.federation.resolve(cfg.hostRef);
  const res = await ctx.connectors.ssh.exec(t, 'sh -c \'if [ "$(id -u)" = 0 ]; then exec sh -s; fi; sudo -n true 2>/dev/null || exit 14; exec sudo -n sh -s\'', { stdin: script, timeoutMs });
  if (res.code !== 0) throw new TraefikError(EXIT[res.code] ?? 'REMOTE_FAILED');
  return res.stdout;
}
export const address = async (ctx, cfg) => (await ctx.federation.resolve(cfg.hostRef)).host ?? null;

/** `version` est validée (`3.x.y`) avant d'entrer dans le script. */
export const installScript = (version) => `command -v systemctl >/dev/null 2>&1 || exit 13
if ! /usr/local/bin/ologicos-traefik version 2>/dev/null | grep -qE '^Version: +${version.replaceAll('.', '\\.')}$'; then
  case "$(uname -m)" in x86_64) A=amd64;; aarch64|arm64) A=arm64;; armv7l) A=armv7;; *) exit 17;; esac
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; cd "$T"
  F=traefik_v${version}_linux_$A.tar.gz
  U=https://github.com/traefik/traefik/releases/download/v${version}
  curl -fsSL -o "$F" "$U/$F" || exit 15
  curl -fsSL -o sums "$U/traefik_v${version}_checksums.txt" || exit 15
  grep -E "  (\\./)?$F$" sums | sed 's#\\./##' | sha256sum -c - >/dev/null || exit 16
  tar -xzf "$F" traefik
  install -m 755 traefik /usr/local/bin/ologicos-traefik
  cd /
fi
`;

export async function apply(ctx, instanceId, cfg, files, { recreate }) {
  if (!recreate) return void await run(ctx, cfg, `set -e\n${put(`${DIR}/dynamic.yml`, files.dynamic.content, '600')}systemctl start ${UNIT}\n`);
  const env = Object.entries(renderEnv(cfg)).map(([k, v]) => `${k}=${v}`).join('\n');
  await run(ctx, cfg, `set -e
${installScript(cfg.version)}mkdir -p ${DIR}
chmod 700 ${DIR}
${put(`${DIR}/traefik.yml`, files.static.content, '600')}${put(`${DIR}/dynamic.yml`, files.dynamic.content, '600')}${put(`${DIR}/env`, `${env}\n`, '600')}${put(`/etc/systemd/system/${UNIT}.service`, unitFile(), '644')}systemctl daemon-reload
systemctl enable ${UNIT} >/dev/null 2>&1
systemctl restart ${UNIT}
`, { timeoutMs: 300_000 });
}

export async function uninstall(ctx, instanceId, cfg) {
  await run(ctx, cfg, `systemctl disable --now ${UNIT} >/dev/null 2>&1 || true\nrm -f /etc/systemd/system/${UNIT}.service\nsystemctl daemon-reload\n`);
}

export async function logs(ctx, instanceId, cfg, { tail }) {
  return (await run(ctx, cfg, `journalctl -u ${UNIT} -n ${Number(tail) | 0} --no-pager -o short-iso\n`)).split('\n').filter(Boolean);
}
