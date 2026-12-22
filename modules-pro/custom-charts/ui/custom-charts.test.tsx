import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { deltaPct, fmt, niceScale, pathOf, segments, stack } from './charts/scale';
import { toCsv } from './export';
import type { Board, QueryResult } from './types';

const board: Board = {
  cols: 2, probes: [],
  charts: [
    { id: 'c1', title: { fr: 'Puissance et température', en: 'Power and temperature' }, gridSpan: 2, height: 'normal', chartType: 'line', stacked: false, smooth: true, fill: 'null',
      series: [
        { id: 's1', label: 'Watts', moduleId: 'server-oob', instanceId: 'o1', metricPath: 'watts', aggregation: 'avg', color: 'series-1', yAxisId: 'left', unit: 'W', multiplier: 1, offset: 0, thresholdValue: 300 },
        { id: 's2', label: 'Inlet', moduleId: 'server-oob', instanceId: 'o1', metricPath: 'inlet', aggregation: 'avg', color: 'series-3', yAxisId: 'right', unit: '°C', multiplier: 1, offset: 0 },
      ] },
    { id: 'c2', title: { fr: 'Jauge', en: 'Gauge' }, gridSpan: 1, height: 'normal', chartType: 'gauge', stacked: false, smooth: true, fill: 'null',
      series: [{ id: 's3', label: 'CPU', moduleId: 'm', instanceId: 'i', metricPath: 'cpu', aggregation: 'last', color: 'series-2', yAxisId: 'left', unit: '%', multiplier: 1, offset: 0 }] },
  ],
};
const st = (a: number, b: number, c: number) => ({ min: a, avg: b, max: c, last: c, count: 3 });
const result: QueryResult = {
  from: 0, to: 180_000, bucketMs: 60_000, range: '1h', times: [0, 60_000, 120_000], partial: true, coverage: 60_000,
  charts: [
    { id: 'c1', series: [{ id: 's1', points: [100, 200, 350], stats: st(100, 216, 350) }, { id: 's2', points: [20, null, 24], stats: st(20, 22, 24) }] },
    { id: 'c2', series: [{ id: 's3', points: [10, 40, 62], stats: st(10, 37, 62) }] },
  ],
};
const apiFetch = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  useInstances: () => ({ data: [{ id: 'b1', name: 'Rack 42U', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:custom-charts', fr, true, true);
  i18n.addResourceBundle('en', 'mod:custom-charts', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/board')) return { instanceId: 'b1', name: 'Rack 42U', config: { refreshSec: 30, defaultRange: '6h' }, board };
    if (url.endsWith('/query')) return result;
    return {};
  });
});

describe('locales & conventions', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  it('FR et EN : mêmes clés', () => expect(keys(fr).sort()).toEqual(keys(en).sort()));
  it('aucune couleur hexadécimale en dur', () => {
    for (const f of walk(__dirname)) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('clés t(...) statiques présentes', () => {
    const has = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined;
    const missing: string[] = [];
    for (const f of walk(__dirname)) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1])) missing.push(`${f}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('clés dynamiques présentes', () => {
    for (const k of ['line', 'area', 'bar', 'gauge', 'stat-sparkline']) expect(fr.type).toHaveProperty(k);
    for (const k of ['15m', '1h', '6h', '24h', '7d', '30d']) expect(fr.range).toHaveProperty(k);
    for (const k of ['series-1', 'series-2', 'series-3', 'series-4', 'series-5', 'series-6', 'warn', 'danger']) expect(fr.color).toHaveProperty(k);
    for (const k of ['avg', 'max', 'min', 'sum', 'last']) expect(fr.agg).toHaveProperty(k);
    for (const k of ['forbidden', 'unknown_source', 'query_failed']) expect(fr.errors).toHaveProperty(k);
    for (const k of ['energy-thermal', 'bandwidth', 'compute-health']) expect(fr.templates).toHaveProperty(k);
  });
});

describe('mathématiques des graphiques', () => {
  it('niceScale : bornes fixes, graduations propres, double axe indépendant', () => {
    expect(niceScale([0, 1387], { min: 0, max: 1500 })).toMatchObject({ min: 0, max: 1500 });
    expect(niceScale([17, 38], { min: 15, max: 45 }).ticks[0]).toBe(15);
    const s = niceScale([3, 97]);
    expect(s.min).toBeLessThanOrEqual(3); expect(s.max).toBeGreaterThanOrEqual(97);
  });
  it('segments coupés par les null, empilement, delta, format', () => {
    expect(segments([{ x: 0, y: 1 }, { x: 1, y: null }, { x: 2, y: 3 }])).toHaveLength(2);
    expect(stack([[1, 2], [3, null]])[1].top).toEqual([4, 2]);
    expect(deltaPct([10, null, 15])).toBe(50);
    expect(deltaPct([0, 5])).toBeNull();
    expect(fmt(null)).toBe('—'); expect(fmt(12.3456)).toBe('12.3');
    expect(pathOf([{ x: 0, y: 0 }, { x: 10, y: 5 }], false)).toBe('M0 0L10 5');
  });
  it('CSV : colonnes par série, null vide, injection de formule neutralisée', () => {
    const b = structuredClone(board); b.charts[0].title.en = '=cmd';
    const csv = toCsv(b, result).split('\n');
    expect(csv[0]).toContain("'=cmd / Watts");
    expect(csv[2].split(',')[2]).toBe('');
    expect(csv).toHaveLength(4);
  });
});

describe('Widget', () => {
  it('affiche la grille de graphiques, le seuil, la jauge et le sélecteur de fenêtre', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="b1" mode="single" />);
    await waitFor(() => expect(screen.getByTestId('board-grid')).toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByTestId('time-chart').length).toBe(1));
    expect(screen.getByTestId('gauge')).toBeInTheDocument();
    expect(screen.getByTestId('threshold')).toBeInTheDocument();
    expect(screen.getByText('Données partielles')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '6 h' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '24 h' }));
    await waitFor(() => expect(apiFetch.mock.calls.some(([u, o]) => String(u).endsWith('/query') && JSON.stringify((o as { json: unknown }).json).includes('"24h"'))).toBe(true));
  });
  it('tableau vide : message d\'invitation', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/board') ? { instanceId: 'b1', name: 'x', config: { refreshSec: 30, defaultRange: '1h' }, board: { cols: 2, charts: [], probes: [] } } : result));
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="b1" mode="single" />);
    await waitFor(() => expect(screen.getByTestId('charts-empty')).toBeInTheDocument());
  });
});
