import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import Widget from './Widget';
import Workspace from './Workspace';
import { csvCell, toCsv, type Snapshot } from './useOracle';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-03-01T12:00:00Z', status: 'degraded', version: '23.4.0.24.05', instanceName: 'FREE', hostName: 'ora1', role: 'PRIMARY', dbName: 'FREE', openMode: 'READ WRITE', logMode: 'ARCHIVELOG', clustered: false, uptimeSec: 90000,
  sessions: { total: 42, active: 5, limit: 300, pct: 14 },
  metrics: { cpuPct: 12.5, dbCpuRatio: 40, activeSessionsAvg: 1.2, tps: 33.4, execPerSec: 120, physReadsPerSec: 4, logicalReadsPerSec: 900, bufferHitPct: 99, openCursors: 77 },
  tablespaces: [{ name: 'USERS', kind: 'PERMANENT', usedMb: 980, sizeMb: 1000, usedPct: 98 }, { name: 'SYSAUX', kind: 'PERMANENT', usedMb: 100, sizeMb: 1000, usedPct: 10 }],
  blocking: { count: 1, maxWaitSec: 30, heads: [{ sid: 10, serial: 1, blockedBy: null, user: 'APP', machine: 'h', program: 'sqlplus', status: 'INACTIVE', event: null, waitSec: 0, sqlId: null, sql: "UPDATE t SET c = '?'", blockedCount: 1, maxWaitSec: 30, children: [] }] },
  alerts: [{ kind: 'tablespace-full', id: 'USERS', severity: 'critical', tablespace: 'USERS', usedPct: 98, thresholdPct: 90 }], unavailable: [], ...over,
});
const apiFetch = vi.fn();
let readOnlyMode = true;

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'ORA-Lab', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:oracle-manager', fr, true, true);
  i18n.addResourceBundle('en', 'mod:oracle-manager', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  apiFetch.mockReset();
  readOnlyMode = true;
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot: snap(), readOnlyMode };
    if (url.includes('/history')) return { samples: [{ ts: 't1', tps: 30, cpuPct: 10, sessions: 40 }, { ts: 't2', tps: 33, cpuPct: 12, sessions: 42 }] };
    if (url.endsWith('/sessions')) return { sessions: [{ sid: 77, serial: 4321, user: 'BOB', status: 'ACTIVE', osUser: 'bob', machine: 'h', program: 'App', blockedBy: null, event: 'db file sequential read', waitSec: 2, lastCallSec: 1, sqlId: 'abc', sql: 'SELECT 1' }] };
    if (url.endsWith('/blocking')) return snap().blocking;
    if (url.endsWith('/sessions/kill')) return { ok: true, sid: 77 };
    if (url.endsWith('/query')) return { columns: ['NAME', 'N'], rows: [{ NAME: 'a,b', N: 1 }, { NAME: '=SUM(A1)', N: 2 }], truncated: false, ms: 7 };
    return { ok: true };
  });
});

describe('locales', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  it('FR et EN ont exactement les mêmes clés', () => { expect(keys(fr).sort()).toEqual(keys(en).sort()); });
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith('.tsx') && !f.includes('.test.') ? [join(d, f)] : []));
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('toutes les clés statiques utilisées par l\'UI existent', () => {
    const have = new Set(keys(fr));
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\('([\w.-]+)'/g)) expect(have.has(m[1]), `${file} : ${m[1]}`).toBe(true);
  });
});

describe('export CSV', () => {
  it('neutralise les formules et échappe les séparateurs', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(toCsv(['A'], [{ A: 'x"y' }])).toBe('A\r\n"x""y"');
  });
});

describe('Widget', () => {
  it('affiche sessions, débit, blocages et tablespace presque plein', async () => {
    render(<Widget instanceId="a" mode="single" />);
    await waitFor(() => expect(screen.getByTestId('ora-sessions').textContent).toContain('42'));
    expect(screen.getByTestId('ora-tps').textContent).toContain('33');
    expect(screen.getByTestId('ora-blocked').textContent).toContain('1');
    expect(screen.getByTestId('ora-badge')).toBeTruthy();
    expect(screen.getByTestId('ora-readonly')).toBeTruthy();
  });
});

describe('Workspace', () => {
  it('vue d\'ensemble, tablespaces et alertes', async () => {
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => expect(screen.getByTestId('ora-overview')).toBeTruthy());
    expect(screen.getByTestId('ora-alerts').textContent).toContain('USERS');
    fireEvent.click(screen.getByRole('tab', { name: 'Tablespaces' }));
    await waitFor(() => expect(screen.getByTestId('ora-tablespaces').textContent).toContain('SYSAUX'));
  });

  it('lecture seule : aucun bouton d\'arrêt de session', async () => {
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('ora-overview'));
    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }));
    await waitFor(() => expect(screen.getByTestId('ora-session-table').textContent).toContain('BOB'));
    expect(screen.queryByTestId('ora-kill')).toBeNull();
    expect(screen.getByTestId('ora-blocking').textContent).toContain('#10');
  });

  it('lecture/écriture : arrêt de session en deux temps (confirmation = SID)', async () => {
    readOnlyMode = false;
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('ora-overview'));
    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }));
    await waitFor(() => screen.getByTestId('ora-kill'));
    fireEvent.click(screen.getByTestId('ora-kill'));
    expect(apiFetch.mock.calls.some((c) => String(c[0]).endsWith('/sessions/kill'))).toBe(false);
    fireEvent.click(screen.getByTestId('ora-kill-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/sessions/kill'), expect.objectContaining({ method: 'POST', json: { sid: 77, confirm: 77 } })));
  });

  it('console : exécute et affiche le résultat', async () => {
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('ora-overview'));
    fireEvent.click(screen.getByRole('tab', { name: 'Console SQL' }));
    fireEvent.click(await screen.findByTestId('ora-run'));
    await waitFor(() => expect(screen.getByTestId('ora-grid').textContent).toContain('=SUM(A1)'));
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/query'), expect.objectContaining({ json: { sql: 'SELECT banner FROM v$version' } }));
  });
});
