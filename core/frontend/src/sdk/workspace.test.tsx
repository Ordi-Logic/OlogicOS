import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useOpenWorkspace, useWorkspaceCloseGuard, useWorkspaceHandoff } from './workspace';
import { matchesOpener } from './fileOpener';
import { useWindows } from '../store/windows';

afterEach(() => { useWindows.getState().reset(); vi.restoreAllMocks(); });

describe('handoffs', () => {
  it('deux fichiers ouverts coup sur coup arrivent tous les deux, dans l’ordre', () => {
    const open = renderHook(() => useOpenWorkspace());
    act(() => {
      open.result.current('ed', { file: { storage: 's', path: 'a' } });
      open.result.current('ed', { file: { storage: 's', path: 'b' } });
    });
    const seen: string[] = [];
    renderHook(() => useWorkspaceHandoff('ed', (h) => { seen.push(h.file!.path); }));
    expect(seen).toEqual(['a', 'b']);
    act(() => open.result.current('ed', { file: { storage: 's', path: 'c' } }));
    expect(seen).toEqual(['a', 'b', 'c']);
  });
});

describe('garde de fermeture', () => {
  it('bloque la fermeture tant que l’utilisateur refuse, puis disparaît avec le travail en attente', () => {
    const id = useWindows.getState().open({ appId: 'workspace', moduleId: 'ed' });
    const guard = renderHook(({ m }: { m: string | null }) => useWorkspaceCloseGuard('ed', m), { initialProps: { m: 'perdre ?' as string | null } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    useWindows.getState().close(id);
    expect(confirm).toHaveBeenCalledWith('perdre ?');
    expect(useWindows.getState().windows).toHaveLength(1);
    guard.rerender({ m: null });
    confirm.mockClear();
    useWindows.getState().close(id);
    expect(confirm).not.toHaveBeenCalled();
    expect(useWindows.getState().windows).toHaveLength(0);
  });
});

describe('matchesOpener', () => {
  const spec = { maxBytes: 100, extensions: ['json', 'yml'], filenames: ['dockerfile', '.env'] };
  it.each([
    ['a.JSON', 10, true], ['compose.yml', null, true], ['Dockerfile', 10, true], ['.env', 10, true],
    ['photo.png', 10, false], ['sans-extension', 10, false], ['gros.json', 101, false],
  ] as const)('%s (%s) → %s', (name, size, expected) => expect(matchesOpener(spec, name, size)).toBe(expected));
});
