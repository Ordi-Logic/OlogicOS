// Table OUI curatée (homelab / réseau), volontairement courte : un préfixe inconnu donne `vendor: null`,
// jamais une hypothèse. Format : préfixe « aabbcc » (24 bits) → constructeur.
const RAW = `
000c29 VMware|005056 VMware|000569 VMware|bc2411 Proxmox (VM)|525400 QEMU/KVM|080027 VirtualBox|00155d Microsoft Hyper-V
b827eb Raspberry Pi|dca632 Raspberry Pi|e45f01 Raspberry Pi|d83add Raspberry Pi|2ccf67 Raspberry Pi
001132 Synology|245ebe QNAP|001422 Dell|1866da Dell|f8bc12 Dell|141877 Dell|002590 Supermicro|0cc47a Supermicro|3cd92b HP
00000c Cisco|000c42 MikroTik|4c5e0c MikroTik|245a4c Ubiquiti|0418d6 Ubiquiti|fcecda Ubiquiti
50c7bf TP-Link|14cc20 TP-Link|001b21 Intel|001788 Philips Hue|18b430 Nest|3c5ab4 Google|f4f5d8 Google
000393 Apple|3c0754 Apple|240ac4 Espressif|30aea4 Espressif|84cca8 Espressif|a4cf12 Espressif|000e58 Sonos
`;
const TABLE = new Map(RAW.split('|').map((s) => s.trim().split(/\s+/)).filter((a) => a.length >= 2 && /^[0-9a-f]{6}$/.test(a[0])).map(([k, ...v]) => [k, v.join(' ')]));

export const normalizeMac = (mac) => {
  const h = String(mac ?? '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return h.length === 12 ? h.match(/../g).join(':') : null;
};

/** → { vendor: string|null, randomized: boolean } ; `randomized` = bit « administré localement » (MAC privée / VM). */
export function lookupVendor(mac) {
  const m = normalizeMac(mac);
  if (!m) return { vendor: null, randomized: false };
  const key = m.replaceAll(':', '').slice(0, 6);
  return { vendor: TABLE.get(key) ?? null, randomized: (parseInt(key.slice(1, 2), 16) & 2) === 2 };
}
