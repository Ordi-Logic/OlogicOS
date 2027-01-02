import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import Widget from './Widget';
import Workspace from './Workspace';

// Équipement injoignable : le serveur ne renvoie que { ts, status, error }. Ni la fenêtre ni le widget ne doivent planter.
const down = { ts: '2026-01-01T00:00:00Z', status: 'down', error: 'CONNECT' };
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: async (url: string) => (url.includes('/latest') ? { instanceId: 'a', snapshot: down } : url.includes('/history') ? { samples: [] } : {}),
  useModuleEvents: () => undefined,
  useWorkspaceHandoff: () => undefined,
  useOpenWorkspace: () => () => undefined,
  useAuthRole: () => true,
  useModules: () => ({ data: [] }),
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'Demo', enabled: true, status: 'down', config: {} }] }),
}));

describe('linux-host-monitor : équipement injoignable', () => {
  // React démonte l'arbre quand un rendu lève : on vérifie que chacun reste affiché une fois les données arrivées.
  it.each([['la fenêtre', () => <Workspace initialInstanceId="a" />], ['le widget', () => <Widget mode="single" instanceId="a" />]])('affiche %s sans planter', async (_n, element) => {
    const view = render(element());
    await new Promise((r) => setTimeout(r, 50));
    expect(view.container.textContent).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/undefined|NaN/);
  });
});
