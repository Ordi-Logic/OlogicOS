import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { forwardRef, useImperativeHandle, useRef } from 'react';
import { decode, encode } from './lib/eol';
import { PLAIN, detectLanguage } from './lib/languages';
import { formatText, validate } from './lib/validate';

describe('fins de ligne et BOM', () => {
  it.each(['a\r\nb\r\n', '\uFEFFa\nb', 'a\nb\r\nc', 'a\rb\n', ''])('aller-retour exact : %j', (raw) => {
    const { text, ...format } = decode(raw);
    expect(encode(text, format)).toBe(raw);
  });
  it('ne convertit que le CRLF uniforme', () => {
    expect(decode('a\r\nb').text).toBe('a\nb');
    expect(decode('a\nb\r\nc').text).toBe('a\nb\r\nc');
  });
});

describe('détection du langage', () => {
  it.each([
    ['a.json', 'JSON'], ['compose.yml', 'YAML'], ['x.yaml', 'YAML'], ['pom.xml', 'XML'], ['a.py', 'Python'], ['a.ts', 'TypeScript'], ['a.php', 'PHP'],
    ['a.go', 'Go'], ['a.rs', 'Rust'], ['a.sh', 'Shell'], ['a.ps1', 'PowerShell'], ['Dockerfile', 'Dockerfile'], ['a.toml', 'TOML'], ['app.conf', 'Properties files'],
    ['.env', 'Shell'], ['notes.inconnu', PLAIN],
  ])('%s → %s', (name, lang) => expect(detectLanguage(name)).toBe(lang));
});

describe('validation et formatage', () => {
  it('JSON : signale la position, refuse de formater un document invalide', () => {
    expect(validate('json', '{"a": 1}')).toEqual([]);
    expect(validate('json', '{"a": }')[0]!.from).toBe(6);
    expect(() => formatText('json', '{"a": }')).toThrow();
    expect(formatText('json', '{"a":1,"big":12345678901234567890}')).toBe('{\n  "a": 1,\n  "big": 12345678901234567890\n}');
  });
  it('JSON : commentaires admis en .jsonc seulement', () => {
    expect(validate('json', '{ // c\n "a": 1 }', 'a.json').length).toBeGreaterThan(0);
    expect(validate('json', '{ // c\n "a": 1 }', 'a.jsonc')).toEqual([]);
  });
  it('YAML : erreurs, documents multiples, commentaires conservés au formatage', () => {
    expect(validate('yaml', 'a: 1\n---\nb: 2\n')).toEqual([]);
    expect(validate('yaml', 'a: [1, 2\n').length).toBeGreaterThan(0);
    expect(formatText('yaml', '# garde\na:    1\n')).toBe('# garde\na: 1\n');
    expect(formatText('yaml', 'a:   1\n---\nb:   2\n')).toBe('a: 1\n---\nb: 2\n');
  });
  it('XML : erreurs et indentation', () => {
    expect(validate('xml', '<a><b>1</b></a>')).toEqual([]);
    expect(validate('xml', '<a><b>1</a>').length).toBeGreaterThan(0);
    expect(formatText('xml', '<a><b>1</b></a>\n')).toBe('<a>\n  <b>1</b>\n</a>\n');
  });
});

// Workspace : CodeMirror est remplacé par une zone de texte (jsdom ne sait pas mesurer l'éditeur).
const apiFetch = vi.fn();
let handoff: ((h: { file: { storage: string; path: string }; nonce: number }) => void) | null = null;
const guard = vi.fn();
class ApiError extends Error {}
vi.mock('@ologicos/sdk', () => ({
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  ApiError,
  Button: ({ variant: _v, ...p }: any) => <button type="button" {...p} />,
  IconButton: ({ icon: _i, label, ...p }: any) => <button type="button" aria-label={label} {...p} />,
  Icon: () => null,
  inputClass: '',
  useAuthRole: () => true,
  useWorkspaceCloseGuard: (_id: string, message: string | null) => guard(message),
  useWorkspaceHandoff: (_id: string, fn: typeof handoff) => { handoff = fn; },
}));
vi.mock('react-i18next', () => {
  const t = (k: string) => k;
  return { useTranslation: () => ({ t, i18n: { language: 'fr' } }) };
});
vi.mock('./CodeEditor', () => ({
  default: forwardRef<unknown, any>(function Fake(p, ref) {
    const el = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(ref, () => ({
      text: () => el.current!.value,
      markSaved: (text: string) => p.onDirty(el.current!.value !== text),
      replaceAll: (text: string) => { el.current!.value = text; },
      focus: () => {},
    }));
    return <textarea ref={el} aria-label={p.filename} defaultValue={p.initialText} onChange={(e) => p.onDirty(e.target.value !== p.initialText)} />;
  }),
}));

describe('Workspace', async () => {
  const { default: Workspace } = await import('./Workspace');
  const { act } = await import('@testing-library/react');
  const open = (path: string) => act(() => handoff!({ file: { storage: 's', path }, nonce: 1 }));

  beforeEach(() => {
    apiFetch.mockReset(); guard.mockClear();
    apiFetch.mockResolvedValue({ content: 'un', hash: 'h1', size: 2, access: 'write' });
    render(<Workspace />);
  });

  it('un onglet par fichier ; rouvrir le même ne le duplique pas', async () => {
    open('a.txt'); open('dir/b.json'); open('a.txt');
    await waitFor(() => expect(screen.getAllByTestId('fe-tab')).toHaveLength(2));
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('enregistre avec l’empreinte lue et propose une issue en cas de conflit', async () => {
    open('a.txt');
    fireEvent.change(await screen.findByLabelText('a.txt'), { target: { value: 'deux' } });
    expect(guard).toHaveBeenLastCalledWith('unsavedWindow');
    apiFetch.mockRejectedValueOnce(new ApiError('CONFLICT'));
    fireEvent.click(screen.getByTestId('fe-save'));
    const overwrite = await screen.findByTestId('fe-conflict-overwrite');
    expect(apiFetch).toHaveBeenLastCalledWith(expect.any(String), { method: 'PUT', json: { storage: 's', path: 'a.txt', content: 'deux', baseHash: 'h1' } });
    apiFetch.mockResolvedValueOnce({ hash: 'h2', size: 4, access: 'write' });
    fireEvent.click(overwrite);
    await waitFor(() => expect(screen.getByTestId('fe-tab').dataset.dirty).toBe('false'));
    expect(apiFetch).toHaveBeenLastCalledWith(expect.any(String), { method: 'PUT', json: { storage: 's', path: 'a.txt', content: 'deux', force: true } });
    expect(guard).toHaveBeenLastCalledWith(null);
  });

  it('fermer un onglet modifié demande confirmation', async () => {
    open('a.txt');
    fireEvent.change(await screen.findByLabelText('a.txt'), { target: { value: 'deux' } });
    fireEvent.click(screen.getByLabelText('actions.closeTab'));
    expect(screen.getByTestId('fe-tab')).toBeTruthy();
    fireEvent.click(screen.getByTestId('fe-confirm'));
    expect(screen.queryByTestId('fe-tab')).toBeNull();
  });

  it('un fichier refusé ne laisse pas d’onglet vide', async () => {
    apiFetch.mockRejectedValueOnce(new ApiError('UNSUPPORTED'));
    open('image.bin');
    await screen.findByRole('alert');
    expect(screen.queryByTestId('fe-tab')).toBeNull();
  });
});
