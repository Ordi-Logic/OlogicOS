import dgram from 'node:dgram';
import { ConnectorError } from './errors.js';
import { ipToInt, classifyIp } from './net.js';

/** MAC `aa:bb:cc:dd:ee:ff` (ou `-`) → 6 octets ; null si invalide, diffusion ou nulle. */
export function parseMac(mac) {
  if (typeof mac !== 'string' || !/^([0-9a-f]{2})([:-])(?:[0-9a-f]{2}\2){4}[0-9a-f]{2}$/i.test(mac)) return null;
  const bytes = Buffer.from(mac.replace(/[:-]/g, ''), 'hex');
  // Bit 0 du premier octet = adresse de groupe : jamais une carte réseau.
  if (bytes[0] & 1 || bytes.every((b) => b === 0)) return null;
  return bytes;
}

/** Paquet magique : 6 × 0xFF puis 16 fois l'adresse MAC (102 octets). */
export const magicPacket = (bytes) => Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(bytes)]);

/**
 * Connecteur Wake-on-LAN : émet le paquet magique en UDP vers des adresses de diffusion du réseau local.
 * Destinations : `255.255.255.255` ou IPv4 privée. `allowLoopback` est réservé aux tests.
 * Erreurs : INVALID_TARGET | CONNECT.
 */
export function createWolConnector({ allowLoopback = false, createSocket = () => dgram.createSocket('udp4') } = {}) {
  function assertDestination(ip) {
    if (ip === '255.255.255.255') return ip;
    const n = ipToInt(ip);
    if (n !== null && (classifyIp(n) === 'private' || (allowLoopback && ip.startsWith('127.')))) return ip;
    throw new ConnectorError('INVALID_TARGET', 'adresse de diffusion privée attendue');
  }

  /** wake(mac, { broadcasts, port = 9, repeat = 3 }) → { ok: true, packets } */
  async function wake(mac, { broadcasts = ['255.255.255.255'], port = 9, repeat = 3 } = {}) {
    const bytes = parseMac(mac);
    if (!bytes) throw new ConnectorError('INVALID_TARGET', 'adresse MAC invalide');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConnectorError('INVALID_TARGET', 'port invalide');
    const targets = [...new Set(broadcasts)].slice(0, 16).map(assertDestination);
    if (!targets.length) throw new ConnectorError('INVALID_TARGET', 'destination manquante');
    const times = Math.min(Math.max(Math.trunc(repeat) || 1, 1), 5);
    const packet = magicPacket(bytes);
    const sock = createSocket();
    let packets = 0;
    try {
      await new Promise((resolve, reject) => { sock.once('error', reject); sock.bind(0, () => { sock.setBroadcast(true); resolve(); }); });
      for (let i = 0; i < times; i += 1) {
        for (const ip of targets) {
          // Une plage sans route (ENETUNREACH) ne doit pas empêcher l'envoi vers les autres.
          await new Promise((resolve) => { sock.send(packet, port, ip, (e) => { if (!e) packets += 1; resolve(); }); });
        }
      }
    } catch {
      throw new ConnectorError('CONNECT', 'envoi Wake-on-LAN impossible');
    } finally {
      sock.close();
    }
    if (!packets) throw new ConnectorError('CONNECT', 'envoi Wake-on-LAN impossible');
    return { ok: true, packets };
  }

  return { wake };
}
