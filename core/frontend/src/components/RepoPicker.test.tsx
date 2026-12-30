import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../i18n';
import { RepoPicker } from './RepoPicker';

const DATA: Record<string, unknown> = {
  sources: { sources: [{ ref: 'gitea:i1', moduleId: 'gitea', name: 'Forge' }] },
  repos: { repos: [{ fullName: 'o/r', private: true, defaultBranch: 'main' }] },
  branches: { defaultBranch: 'main', branches: ['main', 'dev'] },
};
const stub = (data = DATA) => vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(data[/git\/(\w+)/.exec(url)![1]]), { status: 200, headers: { 'content-type': 'application/json' } })));

describe('RepoPicker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('instance puis dépôt puis branche : changer de niveau efface les suivants', async () => {
    stub();
    const onChange = vi.fn();
    const { rerender } = render(<RepoPicker moduleId="demo" value={{ source: '', repo: '', ref: '' }} onChange={onChange} />);
    await screen.findByText('Forge (gitea)');
    fireEvent.change(screen.getByTestId('repo-source'), { target: { value: 'gitea:i1' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: 'gitea:i1', repo: '', ref: '' });
    rerender(<RepoPicker moduleId="demo" value={{ source: 'gitea:i1', repo: 'o/r', ref: '' }} onChange={onChange} />);
    await screen.findByRole('option', { name: 'dev' });
    fireEvent.change(screen.getByTestId('repo-ref'), { target: { value: 'dev' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: 'gitea:i1', repo: 'o/r', ref: 'dev' });
  });

  it('releases : « dernière release » ou un tag précis', async () => {
    stub({ ...DATA, releases: { releases: [{ tag: 'v1.0', name: '', prerelease: false }] } });
    const onChange = vi.fn();
    const value = { source: 'gitea:i1', repo: 'o/r', ref: '' };
    const { rerender } = render(<RepoPicker moduleId="demo" releases value={value} onChange={onChange} />);
    await screen.findByRole('option', { name: 'dev' });
    fireEvent.change(screen.getByTestId('repo-mode'), { target: { value: 'release' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...value, ref: '@release' });
    rerender(<RepoPicker moduleId="demo" releases value={{ ...value, ref: '@release' }} onChange={onChange} />);
    await screen.findByRole('option', { name: 'v1.0' });
    fireEvent.change(screen.getByTestId('repo-release'), { target: { value: 'v1.0' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...value, ref: 'v1.0' });
  });

  it('sans instance disponible : message au lieu des listes', async () => {
    stub({ sources: { sources: [] } });
    render(<RepoPicker moduleId="demo" value={{ source: '', repo: '', ref: '' }} onChange={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('repo-source')).toBeNull());
    expect(screen.getByText(/GitHub/)).toBeTruthy();
  });
});
