import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import fr from '../locales/fr.json';
import i18n from '../../../core/frontend/src/i18n';
import Widget from './Widget';

const sdk = vi.hoisted(() => ({ apiFetch: vi.fn(), instances: [] as { id: string; name: string; enabled: boolean; status: string }[] }));
vi.mock('@ologicos/sdk', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  apiFetch: sdk.apiFetch,
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  useOpenWorkspace: () => vi.fn(),
  useInstances: () => ({ data: sdk.instances }),
}));

const inst = (id: string, name: string) => ({ id, name, enabled: true, status: 'ok' });

beforeEach(async () => {
  i18n.addResourceBundle('fr', 'mod:linux-host-monitor', fr, true, true);
  await i18n.changeLanguage('fr');
  sdk.apiFetch.mockReset();
  sdk.instances = [inst('a', 'Alpha'), inst('b', 'Beta')];
});

describe('widget parc à mettre à jour', () => {
  it('place les correctifs de sécurité avant les hôtes à jour', async () => {
    sdk.apiFetch.mockImplementation(async (url: string) => {
      if (url.includes('/history')) return { samples: [] };
      const secure = url.includes('/b/');
      return { snapshot: { status: 'ok', rebootRequired: false, disks: [] }, updates: { manager: 'apt', total: secure ? 3 : 0, security: secure ? 1 : 0 } };
    });
    render(<Widget mode="aggregate" instanceIds={['a', 'b']} variant="updates" />);
    await screen.findByText(/3 MAJ/);
    await waitFor(() => expect(screen.getAllByRole('listitem').map((li) => li.style.order)).toEqual(['4', '0']));
  });
});
