import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import Widget from './Widget';
import Workspace from './Workspace';

const snapshot = {
  status: 'degraded', at: 1, health: 'HEALTH_WARN', checks: [{ code: 'OSD_DOWN', severity: 'HEALTH_WARN', message: '1 osds down' }],
  osd: { total: 3, up: 2, in: 3, down: [2] }, mon: { total: 3, quorum: 3 }, pg: { total: 100, clean: 90, states: {} },
  capacity: { totalBytes: 1000, usedBytes: 850, usedPct: 85, warnPct: 80 }, perf: { readBytesSec: 0, writeBytesSec: 0, readOpsSec: 0, writeOpsSec: 0 },
};
const apiFetch = vi.fn();
let readOnlyMode = true;

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'Ceph-Lab', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:ceph', fr, true, true);
  i18n.addResourceBundle('en', 'mod:ceph', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  apiFetch.mockReset(); readOnlyMode = true;
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot, readOnlyMode };
    if (url.endsWith('/r/osds')) return { items: [{ osd: 2, host: 'n3', up: false, in: true, state: ['exists'] }] };
    return {};
  });
});

describe('ceph', () => {
  it('Widget : santé, OSD et capacité', async () => {
    render(<Widget instanceId="a" mode="single" />);
    expect((await screen.findByTestId('ceph-widget-health')).textContent).toBe('HEALTH_WARN');
    expect(screen.getByText(/2\/3/)).toBeTruthy();
  });

  it('Workspace : vue d\'ensemble, alertes de santé, mode lecture seule', async () => {
    render(<Workspace initialInstanceId="a" />);
    expect((await screen.findByTestId('ceph-health')).textContent).toBe('HEALTH_WARN');
    expect(screen.getByTestId('ceph-checks').textContent).toContain('OSD_DOWN');
    expect(screen.getByTestId('ceph-mode').textContent).toBe(fr.mode.readOnly);
  });

  it('Workspace : actions OSD désactivées en lecture seule, actives sinon', async () => {
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'OSD' }));
    await screen.findByTestId('ceph-table-osds');
    expect((screen.getByRole('button', { name: fr.act.out }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Workspace : écriture autorisée → appelle l\'action avec le corps attendu', async () => {
    readOnlyMode = false;
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'OSD' }));
    await screen.findByTestId('ceph-table-osds');
    fireEvent.click(screen.getByRole('button', { name: fr.act.out }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/actions/osd_mark'), expect.objectContaining({ method: 'POST', json: { id: 2, action: 'out' } })));
  });

  it('i18n FR/EN : mêmes clés ; aucune couleur hexadécimale dans les sources UI', () => {
    const keys = (o: unknown, p = ''): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}${k}.`)) : [p]);
    expect(keys(fr).sort()).toEqual(keys(en).sort());
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith('.tsx') && !f.includes('.test.') ? [join(d, f)] : []));
    for (const f of walk(__dirname)) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
