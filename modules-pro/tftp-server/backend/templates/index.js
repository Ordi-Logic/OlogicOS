import { createHash } from 'node:crypto';
import { cleanRel } from '../config.js';

/**
 * Catalogue de modèles de boot réseau. Un modèle = fichiers téléchargés (sources officielles, HTTPS, hôtes autorisés, taille bornée),
 * fichiers générés (menus/scripts à partir de l'adresse du serveur) et fichiers à fournir par l'utilisateur (binaires non redistribuables
 * ou trop volumineux). Les noms/descriptions sont dans les locales (`templates.<id>.*`) ; les fichiers de boot par architecture alimentent l'aide DHCP.
 */

const MAX_DOWNLOAD = 8 * 1024 * 1024;
const GITHUB = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];

/** Variables de rendu : adresse du serveur TFTP et URL HTTP de base (facultative, sans `/` final). */
const v = (vars) => ({ tftp: vars.serverIp || '${next-server}', http: vars.httpBase || '' });

const ipxeScript = (vars) => {
  const x = v(vars);
  return [
    '#!ipxe',
    '# Généré par OlogicOS (tftp-server) — modifiez librement, redéployez avec « écraser » pour le remplacer.',
    'dhcp',
    'set menu-default netbootxyz',
    ':menu',
    'menu Boot menu',
    ...(x.http ? [`item --key m local-menu Menu local (${x.http}/menu.ipxe)`] : []),
    'item --key n netbootxyz netboot.xyz (Internet)',
    'item --key s shell iPXE shell',
    'item --key r reboot Redémarrer / Reboot',
    'choose --timeout 15000 --default ${menu-default} selected || goto shell',
    'goto ${selected}',
    '',
    ...(x.http ? [':local-menu', `chain ${x.http}/menu.ipxe || goto failed`] : []),
    ':netbootxyz',
    'chain --autofree https://boot.netboot.xyz || goto failed',
    ':shell',
    'shell',
    ':reboot',
    'reboot',
    ':failed',
    'echo Boot failed, returning to menu',
    'sleep 3',
    'goto menu',
    '',
  ].join('\n');
};

const pxelinuxCfg = () => [
  '# Généré par OlogicOS (tftp-server). Fournir : pxelinux.0, ldlinux.c32, menu.c32, libutil.c32, libcom32.c32 (paquet syslinux).',
  'DEFAULT menu.c32',
  'PROMPT 0',
  'TIMEOUT 100',
  'MENU TITLE Boot menu',
  '',
  'LABEL local',
  '  MENU LABEL Boot from local disk',
  '  LOCALBOOT 0',
  '',
  'LABEL memtest',
  '  MENU LABEL Memtest86+ (fournir memtest/memtest.bin)',
  '  KERNEL memtest/memtest.bin',
  '',
  '# Exemple d\'installateur Linux (adaptez les chemins) :',
  '# LABEL linux',
  '#   MENU LABEL Linux netinstall',
  '#   KERNEL linux/vmlinuz',
  '#   APPEND initrd=linux/initrd.img ip=dhcp',
  '',
].join('\n');

const grubCfg = (vars) => {
  const x = v(vars);
  return [
    '# Généré par OlogicOS (tftp-server). Fournir : grubnetx64.efi (paquet grub-efi-amd64-signed / shim pour Secure Boot).',
    'set timeout=10',
    'set default=0',
    '',
    'menuentry "Boot from local disk" {',
    '  exit',
    '}',
    '',
    'menuentry "Memtest86+ (fournir memtest/memtest.efi)" {',
    '  chainloader (tftp)/memtest/memtest.efi',
    '}',
    '',
    '# Exemple Linux (adaptez les chemins) :',
    '# menuentry "Linux netinstall" {',
    `#   linux (tftp,${x.tftp})/linux/vmlinuz ip=dhcp`,
    `#   initrd (tftp,${x.tftp})/linux/initrd.img`,
    '# }',
    '',
  ].join('\n');
};

const winpeScript = (vars) => {
  const x = v(vars);
  const base = x.http ? `${x.http}/winpe` : 'winpe';
  return [
    '#!ipxe',
    '# Généré par OlogicOS (tftp-server). WinPE via wimboot : privilégiez HTTP (TFTP est lent pour un .wim).',
    'dhcp',
    `set base ${base}`,
    'kernel wimboot',
    'initrd ${base}/BCD BCD',
    'initrd ${base}/boot.sdi boot.sdi',
    'initrd ${base}/boot.wim boot.wim',
    'boot || goto failed',
    ':failed',
    'echo WinPE boot failed',
    'shell',
    '',
  ].join('\n');
};

export const TEMPLATES = [
  {
    id: 'netbootxyz',
    boot: { bios: 'netboot.xyz.kpxe', uefi64: 'netboot.xyz.efi', arm64: 'netboot.xyz-arm64.efi' },
    downloads: [
      { path: 'netboot.xyz.kpxe', url: 'https://boot.netboot.xyz/ipxe/netboot.xyz.kpxe', hosts: ['boot.netboot.xyz'] },
      { path: 'netboot.xyz.efi', url: 'https://boot.netboot.xyz/ipxe/netboot.xyz.efi', hosts: ['boot.netboot.xyz'] },
      { path: 'netboot.xyz-arm64.efi', url: 'https://boot.netboot.xyz/ipxe/netboot.xyz-arm64.efi', hosts: ['boot.netboot.xyz'] },
    ],
    generated: [],
    userProvided: [],
  },
  {
    id: 'ipxe',
    boot: { bios: 'undionly.kpxe', uefi64: 'ipxe.efi', arm64: 'ipxe-arm64.efi', ipxeScript: 'autoexec.ipxe' },
    downloads: [
      { path: 'undionly.kpxe', url: 'https://boot.ipxe.org/undionly.kpxe', hosts: ['boot.ipxe.org'] },
      { path: 'ipxe.efi', url: 'https://boot.ipxe.org/ipxe.efi', hosts: ['boot.ipxe.org'] },
      { path: 'ipxe-arm64.efi', url: 'https://boot.ipxe.org/arm64-efi/ipxe.efi', hosts: ['boot.ipxe.org'] },
    ],
    generated: [{ path: 'autoexec.ipxe', render: ipxeScript }],
    userProvided: [],
  },
  {
    id: 'pxelinux',
    boot: { bios: 'pxelinux.0' },
    downloads: [],
    generated: [{ path: 'pxelinux.cfg/default', render: pxelinuxCfg }],
    userProvided: ['pxelinux.0', 'ldlinux.c32', 'menu.c32', 'libutil.c32', 'libcom32.c32'],
  },
  {
    id: 'grub',
    boot: { uefi64: 'grubnetx64.efi' },
    downloads: [],
    generated: [{ path: 'grub/grub.cfg', render: grubCfg }],
    userProvided: ['grubnetx64.efi'],
  },
  {
    id: 'winpe',
    boot: { bios: 'undionly.kpxe', uefi64: 'ipxe.efi', arm64: 'ipxe-arm64.efi', ipxeScript: 'winpe.ipxe' },
    downloads: [
      { path: 'wimboot', url: 'https://github.com/ipxe/wimboot/releases/latest/download/wimboot', hosts: GITHUB },
    ],
    generated: [{ path: 'winpe.ipxe', render: winpeScript }],
    userProvided: ['undionly.kpxe', 'ipxe.efi'], // fournis par le modèle « ipxe » ; WinPE (BCD, boot.sdi, boot.wim) se sert en HTTP
  },
];

export const templateById = (id) => TEMPLATES.find((t) => t.id === id) ?? null;

/** Vue publique d'un modèle (sans fonctions). */
export const describe = (t) => ({
  id: t.id, boot: t.boot,
  files: [
    ...t.downloads.map((f) => ({ path: f.path, kind: 'download', source: new URL(f.url).host })),
    ...t.generated.map((f) => ({ path: f.path, kind: 'generated' })),
    ...t.userProvided.map((p) => ({ path: p, kind: 'user' })),
  ],
});
export const catalog = () => TEMPLATES.map(describe);

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const HEX64 = /^[a-f0-9]{64}$/;

/** Télécharge en HTTPS depuis un hôte autorisé ; au plus 3 redirections, chacune revérifiée (schéma + hôte). */
export async function download(rest, spec) {
  let url = spec.url;
  for (let hop = 0; hop <= 3; hop++) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || !spec.hosts.includes(u.hostname)) throw Object.assign(new Error('HOST_NOT_ALLOWED'), { code: 'HOST_NOT_ALLOWED' });
    let res;
    try { res = await rest.request({ url: u.href, method: 'GET', responseType: 'buffer', maxBytes: MAX_DOWNLOAD, timeoutMs: 60_000, headers: { accept: '*/*' } }); } catch (e) { throw Object.assign(new Error('DOWNLOAD_FAILED'), { code: e?.code === 'TOO_LARGE' ? 'TOO_LARGE' : 'DOWNLOAD_FAILED' }); }
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers?.location) { url = new URL(res.headers.location, u).href; continue; }
    if (!res.ok || !Buffer.isBuffer(res.body) || res.body.length === 0) throw Object.assign(new Error('DOWNLOAD_FAILED'), { code: 'DOWNLOAD_FAILED' });
    return res.body;
  }
  throw Object.assign(new Error('DOWNLOAD_FAILED'), { code: 'DOWNLOAD_FAILED' });
}

/**
 * Déploie un modèle dans la source (racine du serveur). `io` = { exists(rel), mkdirp(rel), put(rel, buffer, overwrite) } ; `rest` = connecteur REST.
 * Un fichier existant n'est remplacé que si `overwrite`. `expected` : { chemin: sha256 } facultatif, un écart annule le fichier concerné.
 * Retourne un état par fichier, sans jamais lever pour un fichier isolé.
 */
export async function deployTemplate(t, { rest, io, vars, overwrite = false, expected = {}, rootPrefix = '' }) {
  const rel = (p) => (rootPrefix ? `${rootPrefix}/${p}` : p);
  const out = [];
  const place = async (path, produce) => {
    try {
      if (cleanRel(path) !== path) throw Object.assign(new Error('INVALID'), { code: 'INVALID' });
      if (!overwrite && await io.exists(rel(path))) { out.push({ path, status: 'exists' }); return; }
      const buf = await produce();
      const hash = sha256(buf);
      const want = expected[path];
      if (want !== undefined && (!HEX64.test(String(want).toLowerCase()) || want.toLowerCase() !== hash)) { out.push({ path, status: 'hash_mismatch', sha256: hash }); return; }
      const dir = path.split('/').slice(0, -1).join('/');
      if (dir) await io.mkdirp(rel(dir));
      await io.put(rel(path), buf, overwrite);
      out.push({ path, status: 'written', size: buf.length, sha256: hash });
    } catch (e) { out.push({ path, status: 'error', code: typeof e?.code === 'string' ? e.code : 'ERROR' }); }
  };
  for (const f of t.downloads) await place(f.path, () => download(rest, f));
  for (const g of t.generated) await place(g.path, async () => Buffer.from(g.render(vars), 'utf8'));
  const missing = [];
  for (const p of t.userProvided) { if (!(await io.exists(rel(p)).catch(() => false))) missing.push(p); }
  return { template: t.id, files: out, missing };
}
