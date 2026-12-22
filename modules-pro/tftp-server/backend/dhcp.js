import net from 'node:net';
import { templateById } from './templates/index.js';

/**
 * Aide à la configuration DHCP pour démarrer en PXE/iPXE sur ce serveur TFTP. Fonction pure (aucune E/S, aucun secret).
 * Les options à poser : 66 (nom/IP du serveur TFTP) et 67 (fichier de boot) — ou, côté en-tête BOOTP, `siaddr` (next-server) et `file`.
 * Le fichier dépend de l'architecture du client (option 93 : 0 = BIOS, 7/9 = UEFI x64, 11 = ARM64 UEFI) ;
 * un client déjà en iPXE (option 77 « iPXE » / option 175) reçoit un script au lieu du binaire, sinon il bouclerait.
 */

const ARCH = { bios: 0, uefi64: 7, uefi64b: 9, arm64: 11 };
export const NOTES = ['sameNetwork', 'relay', 'firewall', 'chainLoop', 'secureBoot', 'noAuth'];

export function dhcpHints({ serverIp, templateId = 'ipxe', httpBase = '', port = 69 } = {}) {
  const t = templateById(templateId);
  const ip = net.isIPv4(serverIp ?? '') ? serverIp : null;
  const ipv6 = net.isIPv6(serverIp ?? '');
  const s = ip ?? '<IP-DU-SERVEUR-TFTP>';
  const b = t?.boot ?? {};
  const bios = b.bios ?? null; const uefi64 = b.uefi64 ?? null; const arm64 = b.arm64 ?? null;
  const script = b.ipxeScript ?? null;
  const fallback = bios ?? uefi64;
  const q = (f) => `"${f}"`;

  const isc = [
    'option arch code 93 = unsigned integer 16;',
    `next-server ${s};`,
    ...(script ? [`if exists user-class and option user-class = "iPXE" {`, `  filename ${q(script)};`, '} elsif option arch = 00:00 {'] : ['if option arch = 00:00 {']),
    `  filename ${q(bios ?? fallback)};`,
    ...(uefi64 ? [`} elsif option arch = 00:07 or option arch = 00:09 {`, `  filename ${q(uefi64)};`] : []),
    ...(arm64 ? [`} elsif option arch = 00:0b {`, `  filename ${q(arm64)};`] : []),
    '} else {',
    `  filename ${q(fallback)};`,
    '}',
  ].join('\n');

  const dnsmasq = [
    '# dnsmasq fait DHCP seulement : pas de enable-tftp (le TFTP est servi par OlogicOS).',
    ...(script ? ['dhcp-userclass=set:ipxe,iPXE'] : []),
    `dhcp-match=set:bios,option:client-arch,${ARCH.bios}`,
    `dhcp-match=set:efi64,option:client-arch,${ARCH.uefi64}`,
    `dhcp-match=set:efi64,option:client-arch,${ARCH.uefi64b}`,
    `dhcp-match=set:arm64,option:client-arch,${ARCH.arm64}`,
    ...(script ? [`dhcp-boot=tag:ipxe,${script},,${s}`] : []),
    ...(bios ? [`dhcp-boot=tag:bios,${script ? 'tag:!ipxe,' : ''}${bios},,${s}`] : []),
    ...(uefi64 ? [`dhcp-boot=tag:efi64,${script ? 'tag:!ipxe,' : ''}${uefi64},,${s}`] : []),
    ...(arm64 ? [`dhcp-boot=tag:arm64,${script ? 'tag:!ipxe,' : ''}${arm64},,${s}`] : []),
  ].join('\n');

  const windows = [
    `Option 066 « Boot Server Host Name » = ${s}`,
    `Option 067 « Bootfile Name » = ${bios ?? fallback}   (étendue : clients BIOS)`,
    ...(uefi64 ? [`Politique « UEFI x64 » : condition Classe de fournisseur = PXEClient:Arch:00007 → option 067 = ${uefi64}`] : []),
    ...(arm64 ? [`Politique « ARM64 » : condition Classe de fournisseur = PXEClient:Arch:0000B → option 067 = ${arm64}`] : []),
    ...(script ? [`Politique « iPXE » : condition Classe d'utilisateur = iPXE → option 067 = ${script}`] : []),
  ].join('\n');

  const gui = [
    `Next server / TFTP server : ${s}`,
    `Default BIOS filename : ${bios ?? fallback}`,
    ...(uefi64 ? [`UEFI 64-bit filename : ${uefi64}`] : []),
    ...(script ? [`iPXE boot filename : ${script}`] : []),
  ].join('\n');

  const mikrotik = [
    `/ip dhcp-server network set [find] next-server=${s} boot-file-name=${bios ?? fallback}`,
    ...(uefi64 || arm64 || script ? ['# Autres architectures : « matcher » sur l\'option 93 (RouterOS 7) ou réseaux DHCP distincts.'] : []),
  ].join('\n');

  return {
    serverIp: ip, ipv6Unsupported: ipv6, port,
    options: [
      { code: 66, name: 'tftp-server-name', value: s },
      { code: 67, name: 'bootfile-name', value: bios ?? fallback },
      { code: 93, name: 'client-system-architecture', value: 'selector' },
      { code: 175, name: 'ipxe-encapsulated', value: 'detect (iPXE)' },
    ],
    bootfiles: { bios, uefi64, arm64, ipxeScript: script },
    firewall: { udp: [port], ephemeral: true },
    notes: NOTES,
    httpBase: httpBase || null,
    snippets: { isc, dnsmasq, windows, opnsense: gui, pfsense: gui, mikrotik },
  };
}
