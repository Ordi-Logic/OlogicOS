import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, act } from '@testing-library/react';
import { useConfirm } from './confirm';

let api: ReturnType<typeof useConfirm>;
function Host() { api = useConfirm(); return <>{api.dialog}</>; }

describe('useConfirm', () => {
  it('confirme, annule, et exige le texte attendu', async () => {
    render(<Host />);
    let r: boolean | string | null | undefined;
    await act(async () => { void api.confirm({ message: 'Supprimer ?' }).then((v) => { r = v; }); });
    await act(async () => { fireEvent.click(screen.getByTestId('confirm-ok')); });
    expect(r).toBe(true);
    await act(async () => { void api.confirm({ message: 'Supprimer ?' }).then((v) => { r = v; }); });
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
    expect(r).toBe(false);
    await act(async () => { void api.confirm({ message: 'Taper web', expect: 'web' }).then((v) => { r = v; }); });
    expect(screen.getByTestId('confirm-ok')).toBeDisabled();
    await act(async () => { fireEvent.change(screen.getByTestId('confirm-input'), { target: { value: 'web' } }); });
    await act(async () => { fireEvent.click(screen.getByTestId('confirm-ok')); });
    expect(r).toBe(true);
    await act(async () => { void api.prompt({ message: 'Nom', initial: 'copie' }).then((v) => { r = v; }); });
    await act(async () => { fireEvent.click(screen.getByTestId('confirm-ok')); });
    expect(r).toBe('copie');
  });
});
