import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../i18n';
import { InstancePicker } from './InstancePicker';
import { useAuth } from '../auth/session';
import { useInstanceCreator } from '../sdk/instanceCreator';
import { useWindows } from '../store/windows';

function mount({ role = 'admin', singleton = false, allowCreate = true, onChange = () => {} } = {}) {
  useAuth.getState().setUser({ id: 'u', email: 'a@b.c', role } as never);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(['modules'], [{ id: 'demo', status: 'loaded', manifest: { id: 'demo', singleton } }]);
  client.setQueryData(['instances', 'demo'], [{ id: 'i1', moduleId: 'demo', name: 'Une', enabled: true }]);
  render(<QueryClientProvider client={client}><InstancePicker moduleId="demo" value="i1" onChange={onChange} allowCreate={allowCreate} /></QueryClientProvider>);
  return screen.getAllByRole('option');
}
const create = /Nouvelle instance|New instance/;

describe('InstancePicker', () => {
  afterEach(() => { useAuth.getState().setUser(null as never); useWindows.getState().reset(); useInstanceCreator.setState({ pending: null }); });

  it('admin : dernière option = création, qui ouvre la modale sans changer la sélection', () => {
    const onChange = vi.fn();
    const opts = mount({ onChange });
    const last = opts[opts.length - 1] as HTMLOptionElement;
    expect(last.textContent).toMatch(create);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: last.value } });
    expect(onChange).not.toHaveBeenCalled();
    expect(useInstanceCreator.getState().pending?.moduleId).toBe('demo');
    expect(useWindows.getState().windows).toHaveLength(1);
  });

  it.each([
    ['opérateur', { role: 'operator' }],
    ['lecteur', { role: 'viewer' }],
    ['singleton déjà créé', { singleton: true }],
    ['allowCreate=false', { allowCreate: false }],
  ])('pas d’option de création : %s', (_label, props) => {
    expect(mount(props).some((o) => create.test(o.textContent ?? ''))).toBe(false);
  });
});
