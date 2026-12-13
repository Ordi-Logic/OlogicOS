import { execFile } from 'node:child_process';

// Moteur optionnel `nmap-cli`. execFile (aucun shell) ; IP et ports déjà validés par ranges.js / ports.js.
// nmap ne fait que la découverte + l'état des ports ; l'identification applicative reste celle du module.
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const CHUNK = 256;

export function nmapAvailable(bin = process.env.NMAP_BIN || 'nmap') {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 4000, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err) return resolve({ available: false });
      resolve({ available: true, version: (/Nmap version ([\d.]+)/.exec(String(stdout)) ?? [])[1] ?? null });
    });
  });
}

/** XML nmap → [{ ip, mac, vendor, latencyMs, openPorts:[{port, state}] }] (hôtes « up » seulement). Parseur minimal borné. */
export function parseNmapXml(xml) {
  const hosts = [];
  const text = String(xml).slice(0, 16 * 1024 * 1024);
  for (const m of text.matchAll(/<host[ >][\s\S]*?<\/host>/g)) {
    const h = m[0];
    if (!/<status state="up"/.test(h)) continue;
    const ip = /<address addr="([\d.]+)" addrtype="ipv4"/.exec(h)?.[1];
    if (!ip || !IPV4.test(ip)) continue;
    const mac = /<address addr="([0-9A-Fa-f:]{17})" addrtype="mac"(?: vendor="([^"]{0,64})")?/.exec(h);
    const srtt = /<times srtt="(\d+)"/.exec(h)?.[1];
    const openPorts = [];
    for (const p of h.matchAll(/<port protocol="tcp" portid="(\d{1,5})"><state state="open"/g)) openPorts.push({ port: Number(p[1]), state: 'open' });
    hosts.push({ ip, mac: mac?.[1]?.toLowerCase() ?? null, vendor: mac?.[2] ?? null, latencyMs: srtt ? Math.max(1, Math.round(Number(srtt) / 1000)) : null, openPorts });
  }
  return hosts;
}

/** Scanne des IP par paquets de 256. Lève `nmap_unavailable` / `nmap_failed` (codes, jamais le texte brut). */
export async function nmapScan(ips, ports, { timeoutMs = 800, signal, bin = process.env.NMAP_BIN || 'nmap', onChunk } = {}) {
  if (!ips.every((i) => IPV4.test(i))) throw Object.assign(new Error('invalid_target'), { code: 'invalid_target' });
  if (!ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536)) throw Object.assign(new Error('invalid_target'), { code: 'invalid_target' });
  const out = [];
  for (let i = 0; i < ips.length; i += CHUNK) {
    if (signal?.aborted) break;
    const chunk = ips.slice(i, i + CHUNK);
    const args = ['-oX', '-', '-n', '-T4', '--max-retries', '1', '--host-timeout', `${Math.max(5, Math.ceil(timeoutMs / 100))}s`, '--initial-rtt-timeout', `${timeoutMs}ms`, '--max-rtt-timeout', `${timeoutMs}ms`, '-p', ports.join(','), ...chunk];
    const xml = await new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024, signal }, (err, stdout) => {
        if (err) return reject(Object.assign(new Error(err.code === 'ENOENT' ? 'nmap_unavailable' : 'nmap_failed'), { code: err.code === 'ENOENT' ? 'nmap_unavailable' : 'nmap_failed' }));
        resolve(stdout);
      });
    });
    const parsed = parseNmapXml(xml);
    out.push(...parsed);
    onChunk?.(Math.min(i + CHUNK, ips.length), ips.length);
  }
  return out;
}
