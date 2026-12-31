import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';

let snapshot: unknown;
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: async (url: string) => (url.endsWith('/clients')
    ? { clients: [], auto: [{ name: 'laptop', ip: '192.168.1.10' }] }
    : url.includes('/history') ? { samples: [] } : url.endsWith('/latest') ? { snapshot, pendingChanges: false } : snapshot),
  useModuleEvents: () => undefined,
  useInstances: () => ({ data: [{ id: 'a', name: 'inst-a', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  getI18n().addResourceBundle('fr', 'mod:docker-manager', fr, true, true);
  await getI18n().changeLanguage('fr');
});

const mount = async (variant: string, compact?: boolean) => {
  const { default: Widget } = await import('./Widget');
  return render(<Widget instanceId="a" mode="single" variant={variant} compact={compact} />);
};

describe('modèles de widget', () => {
  const ctr = (name: string, cpuPct: number, memUsed: number, state = 'running') => ({ id: name, name, state, cpuPct, memUsed, memPct: 10 });
  it.each([['top-cpu', ['web', 'db']], ['top-mem', ['db', 'web']]])('%s', async (variant, expected) => {
    snapshot = { status: 'ok', engine: { cpus: 4 }, containers: [ctr('db', 5, 900), ctr('web', 50, 100), ctr('off', 99, 999, 'exited')] };
    await mount(variant);
    await screen.findAllByRole('meter');
    expect(screen.getAllByRole('meter').map((m) => m.getAttribute('aria-label'))).toEqual(expected);
  });
});
