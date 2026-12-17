const CERT = `-----BEGIN CERTIFICATE-----
MIIB0zCCAXqgAwIBAgIUYp8sXVBazmYNj0JZ32wpW2/21n4wCgYIKoZIzj0EAwIw
LzEVMBMGA1UEAwwMbmFzLnRlc3QubGFuMRYwFAYDVQQKDA1PbG9naWNPUyBUZXN0
MCAXDTI2MTIxNzAyMTIwNloYDzIxMjYxMTIzMDIxMjA2WjAvMRUwEwYDVQQDDAxu
YXMudGVzdC5sYW4xFjAUBgNVBAoMDU9sb2dpY09TIFRlc3QwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAATwdifUUqe2YIwWzdpDei5BRYD54Q59/sKcDL4+csquSJe7
GCzq3kEOqocc6F70G71O7+zMJCZjz4urolhjwwoVo3IwcDAdBgNVHQ4EFgQUkoCo
sY4XiPvYKTEldH+OhrxIwXYwHwYDVR0jBBgwFoAUkoCosY4XiPvYKTEldH+OhrxI
wXYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHREEFjAUggxuYXMudGVzdC5sYW6HBMCo
AQowCgYIKoZIzj0EAwIDRwAwRAIgQUIrXJRMs1fykKDxTvgKrTqRsPXg2qpoXhjS
fNQ4ZxUCIFmw0u1ePZkur7ERhkmoA73UtHUDvh00xRZ/evIo2SKm
-----END CERTIFICATE-----`;
import { describe, expect, it } from 'vitest';
import { subnet, vlsm, parseV6, formatV6 } from './cidr';
import { macFormats } from './mac';
import { raid, type Level } from './raid';
import * as C from './codecs';
import { decodeJwt } from './jwt';
import { formatInZone, toEpochMs } from './time';
import { CHARSETS, generatePassphrase, generatePassword } from './password';
import { hashAll } from './hash';
import { parseData, serializeData } from './dataformat';
import { describeCron } from './cron';
import { inspectCertificates } from './x509';
import { runRegex } from './regex';
import { computeDiff } from './diff';

describe('CIDR', () => {
  it('IPv4 /24, avec préfixe ou masque pointé', () => {
    const s = subnet('192.168.10.77/24');
    expect(s).toMatchObject({ network: '192.168.10.0', broadcast: '192.168.10.255', first: '192.168.10.1', last: '192.168.10.254', netmask: '255.255.255.0', wildcard: '0.0.0.255', hosts: '254' });
    expect(subnet('192.168.10.77 255.255.255.0')).toEqual(s);
  });
  it('cas limites /31, /32, /0', () => {
    expect(subnet('10.0.0.0/31')).toMatchObject({ hosts: '2', broadcast: null, first: '10.0.0.0', last: '10.0.0.1' });
    expect(subnet('10.0.0.9/32').hosts).toBe('1');
    expect(subnet('10.0.0.9/0').total).toBe('4294967296');
  });
  it('IPv6', () => {
    expect(subnet('2001:db8:abcd:12::1/64')).toMatchObject({ network: '2001:db8:abcd:12::', last: '2001:db8:abcd:12:ffff:ffff:ffff:ffff', hosts: '18446744073709551616', broadcast: null });
    for (const a of ['::', '::1', '2001:db8::1', 'fe80::1:2:3:4']) expect(formatV6(parseV6(a)!)).toBe(a);
    expect(formatV6(parseV6('::ffff:192.168.1.1')!)).toBe('::ffff:c0a8:101');
  });
  it('refuse les entrées invalides', () => {
    for (const bad of ['', '300.1.1.1/24', '10.0.0.1/33', '10.0.0.1/255.0.255.0', '2001:db8:::1', '1:2:3', '::1/129']) expect(() => subnet(bad), bad).toThrow();
  });
  it('VLSM : du plus grand au plus petit, et manque de place', () => {
    expect(vlsm('192.168.1.0/24', [25, 100, 50, 2]).map((r) => r.cidr)).toEqual(['192.168.1.0/25', '192.168.1.128/26', '192.168.1.192/27', '192.168.1.224/30']);
    expect(() => vlsm('192.168.1.0/24', [200, 100])).toThrow('vlsmNoSpace');
    expect(() => vlsm('2001:db8::/64', [10])).toThrow('vlsmIpv4Only');
  });
});

describe('MAC', () => {
  it.each(['AA:BB:CC:DD:EE:FF', 'aa-bb-cc-dd-ee-ff', 'aabb.ccdd.eeff', 'AABBCCDDEEFF'])('%s', (input) => {
    expect(macFormats(input)).toEqual({ colon: 'AA:BB:CC:DD:EE:FF', hyphen: 'aa-bb-cc-dd-ee-ff', cisco: 'aabb.ccdd.eeff', bare: 'AABBCCDDEEFF' });
  });
  it('refuse le reste', () => { for (const bad of ['aa:bb', 'gg:bb:cc:dd:ee:ff', 'aa:bb-cc:dd-ee:ff']) expect(() => macFormats(bad), bad).toThrow(); });
});

describe('RAID / ZFS', () => {
  it.each<[Level, number, number, number]>([
    ['raid0', 4, 16, 0], ['raid1', 2, 4, 1], ['raid5', 4, 12, 1], ['raid6', 6, 16, 2], ['raid10', 4, 8, 1], ['raidz1', 3, 8, 1], ['raidz2', 6, 16, 2], ['raidz3', 8, 20, 3],
  ])('%s × %i disques de 4 To', (level, n, usable, tolerance) => {
    expect(raid(level, n, 4)).toMatchObject({ raw: n * 4, usable, tolerance, redundancy: n * 4 - usable });
  });
  it('nombre de disques invalide', () => {
    expect(() => raid('raid5', 2, 4)).toThrow('raidMinDisks');
    expect(() => raid('raid10', 5, 4)).toThrow('raidEvenDisks');
  });
});

describe('codecs', () => {
  const s = 'Réseau <b>"Montréal"</b> & café ☕';
  it('allers-retours UTF-8', () => {
    expect(C.base64Decode(C.base64Encode(s))).toBe(s);
    expect(C.urlDecode(C.urlEncode(s))).toBe(s);
    expect(C.hexDecode(C.hexEncode(s))).toBe(s);
    expect(C.htmlDecode(C.htmlEncode(s))).toBe(s);
  });
  it('vecteurs', () => {
    expect(C.base64Encode('été')).toBe('w6l0w6k=');
    expect(C.hexEncode('AZ')).toBe('415a');
    expect(C.htmlDecode('&eacute;t&eacute; </textarea><script>')).toBe('été </textarea><script>');
  });
  it('erreurs', () => {
    expect(() => C.base64Decode('%%%')).toThrow('invalidBase64');
    expect(() => C.urlDecode('%E0%A4%A')).toThrow('invalidUrlEncoding');
    expect(() => C.hexDecode('abc')).toThrow('invalidHex');
    expect(() => C.hexDecode('ff')).toThrow('notUtf8');
  });
});

describe('JWT', () => {
  const b64 = (o: object) => C.base64Encode(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const make = (p: object) => `${b64({ alg: 'HS256' })}.${b64(p)}.sig`;
  it('lit header, payload et état des dates', () => {
    const d = decodeJwt(make({ sub: 'x', iat: 1000, nbf: 3000, exp: 1500 }), 2_000_000);
    expect(d.header.alg).toBe('HS256');
    expect(d.claims.map((c) => [c.name, c.state])).toEqual([['iat', 'past'], ['nbf', 'notYet'], ['exp', 'expired']]);
  });
  it('refuse un jeton mal formé, signale un JWE', () => {
    expect(() => decodeJwt('abc')).toThrow('invalidJwt');
    expect(() => decodeJwt('a.b.c.d.e')).toThrow('encryptedJwt');
  });
});

describe('timestamps', () => {
  it('secondes, millisecondes, ISO', () => {
    expect(toEpochMs('1700000000', 'auto')).toBe(1_700_000_000_000);
    expect(toEpochMs('1700000000000', 'auto')).toBe(1_700_000_000_000);
    expect(toEpochMs('2023-11-14T22:13:20Z', 'auto')).toBe(1_700_000_000_000);
  });
  it('America/Toronto, hiver et été', () => {
    expect(formatInZone(1_700_000_000_000)).toBe('2023-11-14 17:13:20');
    expect(toEpochMs('2023-11-14 17:13:20', 'local')).toBe(1_700_000_000_000);
    expect(toEpochMs('2026-07-01 12:00:00', 'local')).toBe(Date.parse('2026-07-01T16:00:00Z'));
  });
  it('heure inexistante au passage à l\'heure d\'été', () => {
    expect(() => toEpochMs('2026-03-08 02:30:00', 'local')).toThrow('invalidDate');
  });
});

describe('mots de passe', () => {
  it('longueur, présence de chaque jeu, entropie', () => {
    for (let i = 0; i < 100; i++) {
      const { value, entropy } = generatePassword(12, ['lower', 'upper', 'digits', 'symbols'], false);
      expect(value).toHaveLength(12);
      for (const set of Object.values(CHARSETS)) expect([...value].some((c) => set.includes(c))).toBe(true);
      expect(entropy).toBeCloseTo(12 * Math.log2(Object.values(CHARSETS).join('').length));
    }
  });
  it('exclusion des caractères ambigus', () => {
    expect(generatePassword(256, ['lower', 'upper', 'digits'], true).value).not.toMatch(/[Il1O0o]/);
  });
  it('passphrase', () => {
    const list = Array.from({ length: 2048 }, (_, i) => `m${i}`);
    const r = generatePassphrase(6, '-', list);
    expect(r.value.split('-')).toHaveLength(6); expect(r.entropy).toBe(66);
  });
});

describe('hash', () => {
  it('vecteurs « abc »', () => {
    expect(hashAll('abc')).toEqual({
      MD5: '900150983cd24fb0d6963f7d28e17f72',
      'SHA-1': 'a9993e364706816aba3e25717850c26c9cd0d89d',
      'SHA-256': 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      'SHA-512': 'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    });
  });
});

describe('JSON / YAML / XML', () => {
  it('JSON → YAML → JSON', () => {
    const v = { a: 1, b: ['x', 'y'] };
    expect(parseData(serializeData(v, 'yaml', 2), 'yaml')).toEqual(v);
    expect(serializeData(v, 'json', 0)).toBe('{"a":1,"b":["x","y"]}');
  });
  it('XML : attributs et zéros initiaux conservés ; racine ajoutée au besoin', () => {
    expect(parseData('<h id="1"><code>007</code></h>', 'xml')).toEqual({ h: { code: '007', '@_id': '1' } });
    expect(serializeData({ a: 1, b: 2 }, 'xml', 0)).toBe('<root><a>1</a><b>2</b></root>');
  });
  it('erreurs de syntaxe par format', () => {
    expect(() => parseData('{', 'json')).toThrow('invalidJson');
    expect(() => parseData('a: [', 'yaml')).toThrow('invalidYaml');
    expect(() => parseData('<a><b></a>', 'xml')).toThrow('invalidXml');
  });
});

describe('cron', () => {
  const from = new Date('2026-01-05T12:00:00Z');
  it('description FR et EN, 5 prochaines dates dans le fuseau demandé', () => {
    const fr = describeCron('30 2 * * *', 'fr', 'America/Toronto', from);
    expect(fr.description).toMatch(/02:30/);
    expect(fr.next).toHaveLength(5);
    expect(fr.next[0].toISOString()).toBe('2026-01-06T07:30:00.000Z');
    expect(describeCron('*/5 * * * *', 'en', 'UTC', from).description).toMatch(/Every 5 minutes/i);
  });
  it('expression invalide', () => { expect(() => describeCron('99 * * * *', 'fr', 'UTC')).toThrow('invalidCron'); });
});

describe('X.509', () => {
  it('CN, SAN, jours restants, empreinte', () => {
    const [c] = inspectCertificates(CERT);
    expect(c.cn).toBe('nas.test.lan');
    expect(c.sans).toEqual(['DNS: nas.test.lan', 'IP: 192.168.1.10']);
    expect(c.daysLeft).toBeGreaterThan(30000);
    expect(c.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });
  it('refuse une clé privée et du texte quelconque', () => {
    expect(() => inspectCertificates('-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----')).toThrow('privateKeyPasted');
    expect(() => inspectCertificates('bonjour')).toThrow('invalidCertificate');
  });
});

describe('regex', () => {
  it('groupes numérotés et nommés', () => {
    const r = runRegex('(?<octet>\\d+)\\.', 'g', '10.20.x');
    expect(r.ok && r.matches.map((m) => m.text)).toEqual(['10.', '20.']);
    expect(r.ok && r.matches[0].groups).toEqual([{ name: '1', value: '10' }, { name: 'octet', value: '10' }]);
  });
  it('sans g : première seulement ; correspondance vide : termine ; motif invalide : erreur', () => {
    const one = runRegex('a', '', 'aaa');
    expect(one.ok && one.matches).toHaveLength(1);
    expect(runRegex('x*', 'g', 'abc').ok).toBe(true);
    expect(runRegex('(', 'g', 'abc').ok).toBe(false);
  });
});

describe('diff', () => {
  it('unifié et côte à côte', () => {
    const d = computeDiff('a\nb\nc', 'a\nB\nc\nd');
    expect(d.unified.map((r) => r.kind)).toEqual(['same', 'del', 'add', 'same', 'add']);
    expect(d.split).toEqual([
      { kind: 'same', left: 'a', right: 'a', leftNo: 1, rightNo: 1 },
      { kind: 'change', left: 'b', right: 'B', leftNo: 2, rightNo: 2 },
      { kind: 'same', left: 'c', right: 'c', leftNo: 3, rightNo: 3 },
      { kind: 'add', left: null, right: 'd', leftNo: null, rightNo: 4 },
    ]);
  });
});
