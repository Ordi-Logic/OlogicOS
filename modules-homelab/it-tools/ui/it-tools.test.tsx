import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';

let admin = true;
const open = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  useAuthRole: () => admin,
  useOpenWorkspace: () => open,
  useIsPocket: () => false,
}));

import Workspace from './Workspace';
import Widget from './Widget';
import { TOOLS } from './registry';
import SshKeys from './tools/security/SshKeys';
import Dns from './tools/network/Dns';
import TcpCheck from './tools/network/TcpCheck';
import TlsInspect from './tools/network/TlsInspect';

const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${p}${k}.`) : [p + k])).sort();

beforeAll(async () => {
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:it-tools', fr, true, true);
  i18n.addResourceBundle('en', 'mod:it-tools', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => { admin = true; open.mockClear(); });

describe('it-tools', () => {
  it('parité des clés fr / en, et chaque outil a un nom', () => {
    expect(keys(fr)).toEqual(keys(en));
    for (const x of TOOLS) expect(keys(fr)).toContain(`tools.${x.id}.name`);
  });

  it('la recherche filtre sans tenir compte des accents', () => {
    render(<Workspace />);
    fireEvent.change(screen.getByTestId('it-search'), { target: { value: 'resolution' } });
    expect(screen.getAllByTestId('it-nav-network-dns')).toHaveLength(1);
    expect(screen.queryByTestId('it-nav-dev-regex')).toBeNull();
  });

  it('Ctrl+K donne le focus à la recherche', () => {
    render(<Workspace />);
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByTestId('it-search'));
  });

  it('badge local ou backend selon l\'outil actif', () => {
    render(<Workspace />);
    expect(screen.getByTestId('it-badge')).toHaveTextContent('Exécution locale (Zero-Trust)');
    fireEvent.click(screen.getByTestId('it-nav-network-tls'));
    expect(screen.getByTestId('it-badge')).toHaveTextContent('Requête Backend');
  });

  it('favoris persistés dans localStorage et repris par le widget, qui ouvre l\'outil choisi', () => {
    const ws = render(<Workspace />);
    fireEvent.click(screen.getByTestId('it-nav-dev-regex'));
    fireEvent.click(screen.getByLabelText('Ajouter aux favoris'));
    expect(JSON.parse(localStorage.getItem('ologicos.it-tools.favorites')!)).toContain('regex');
    ws.unmount();
    render(<Widget mode="single" instanceId="i1" />);
    fireEvent.click(screen.getByTestId('it-shortcut-regex'));
    expect(open).toHaveBeenCalledWith('it-tools', expect.objectContaining({ prompt: 'regex', instanceId: 'i1' }));
  });

  it.each([['DNS', Dns], ['TLS', TlsInspect], ['TCP', TcpCheck], ['SSH', SshKeys]] as const)('%s : réservé aux admin / operator', (_name, C) => {
    admin = false;
    render(<C />);
    expect(screen.getByText(fr.workspace.restricted)).toBeInTheDocument();
  });
});
