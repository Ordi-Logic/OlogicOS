import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';

vi.mock('../../registry', async (orig) => {
  const real = await orig<typeof import('../../registry')>();
  const demo = real.createRegistry({
    manifests: {
      '/demo/module.json': {
        id: 'demo', version: '1.0.0', name: 'Démo',
        instanceConfig: { schema: [{ key: 'host', type: 'string', required: true }, { key: 'token', type: 'secret', default: 'nope' }] },
        mcp: { tools: [{ name: 'demo_get', description: 'Lire', readOnly: true }, { name: 'demo_hidden', description: 'Interne', internal: true }] },
      },
    },
    widgets: {}, workspaces: {}, settings: {}, locales: {},
    help: { '/demo/help/fr.md': async () => '## Guide de démonstration' },
  });
  return { ...real, getModuleUi: (id: string) => demo.get(id) };
});

import { Window } from '../Window';
import { useWindows } from '../../store/windows';

function show(moduleId?: string) {
  useWindows.getState().open({ appId: moduleId ? 'workspace' : 'events', moduleId });
  const win = useWindows.getState().windows[0]!;
  render(<Window win={win} title="t" icon="box"><p>contenu</p></Window>);
}

beforeEach(() => { localStorage.clear(); useWindows.getState().reset(); });

describe('aide d\'un module', () => {
  it('pas de bouton pour une application du cœur', () => {
    show();
    expect(screen.queryByTestId('win-help')).toBeNull();
  });

  it('ouvre le guide et la référence à côté du module, puis les ferme', async () => {
    show('demo');
    fireEvent.click(screen.getByTestId('win-help'));
    expect(await screen.findByText('Guide de démonstration')).toBeInTheDocument();
    expect(screen.getByText('contenu')).toBeInTheDocument();
    const help = screen.getByTestId('module-help');
    expect(help).toHaveTextContent('demo_get');
    expect(help).not.toHaveTextContent('demo_hidden');
    expect(help).not.toHaveTextContent('nope');
    fireEvent.click(screen.getByTestId('module-help-close'));
    expect(screen.queryByTestId('module-help')).toBeNull();
  });
});
