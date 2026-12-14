import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Strategy = (u: URL, method: string, mode: string, origin: string) => string;
const src = readFileSync(`${process.cwd()}/public/sw.js`, 'utf8');
const mod = { exports: {} as { strategyFor: Strategy } };
new Function('module', 'self', src.replace(/self\.addEventListener/g, '(()=>{})'))(mod, { addEventListener() {}, location: { origin: 'https://x' } });
const s = (path: string, method = 'GET', mode = 'cors') => mod.exports.strategyFor(new URL(path, 'https://x'), method, mode, 'https://x');

describe('service worker : règles réseau', () => {
  it('ne touche jamais /api, /mcp ni /socket.io', () => {
    for (const p of ['/api/instances', '/api/modules/x/y?a=1', '/mcp', '/socket.io/?EIO=4', '/api']) expect(s(p)).toBe('bypass');
    expect(s('/api/instances', 'GET', 'navigate')).toBe('bypass');
  });
  it('ignore les requêtes non-GET et cross-origin', () => {
    expect(s('/assets/a.js', 'POST')).toBe('bypass');
    expect(mod.exports.strategyFor(new URL('https://autre/assets/a.js'), 'GET', 'cors', 'https://x')).toBe('bypass');
  });
  it('met en cache uniquement les statiques', () => {
    expect(s('/', 'GET', 'navigate')).toBe('navigate');
    expect(s('/assets/index-abc.js')).toBe('immutable');
    expect(s('/icons/icon-192.png')).toBe('revalidate');
  });
});
