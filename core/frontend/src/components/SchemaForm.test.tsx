import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLanguage } from '../i18n';
import { SchemaForm, buildConfig, isSecret, validateField } from './SchemaForm';
import { ApiError } from '../auth/session';
import type { FieldDef, Manifest } from '../types';

beforeAll(() => setLanguage('fr'));
const f = (o: Partial<FieldDef> & { key: string; type: FieldDef['type'] }): FieldDef => o as FieldDef;
const create = { isCreate: true, hasSecret: false };

describe('validateField', () => {
  it('requis, nombre borné, url http(s), durée, select', () => {
    expect(validateField(f({ key: 'a', type: 'string', required: true }), '', create)).toEqual({ key: 'form.required' });
    expect(validateField(f({ key: 'a', type: 'string', required: true, default: 'x' }), '', create)).toBeNull();
    expect(validateField(f({ key: 'n', type: 'number', min: 1, max: 5 }), '0', create)?.key).toBe('form.min');
    expect(validateField(f({ key: 'n', type: 'number', min: 1, max: 5 }), '9', create)?.key).toBe('form.max');
    expect(validateField(f({ key: 'n', type: 'number' }), 'abc', create)?.key).toBe('form.number');
    expect(validateField(f({ key: 'u', type: 'url' }), 'javascript:alert(1)', create)?.key).toBe('form.url');
    expect(validateField(f({ key: 'u', type: 'url' }), 'https://h:8006', create)).toBeNull();
    expect(validateField(f({ key: 'd', type: 'duration' }), '30s', create)).toBeNull();
    expect(validateField(f({ key: 'd', type: 'duration' }), '30', create)?.key).toBe('form.duration');
    expect(validateField(f({ key: 's', type: 'select', options: ['a', 'b'] }), 'c', create)?.key).toBe('form.select');
  });

  it('secret requis : obligatoire à la création, facultatif en édition si déjà défini', () => {
    const s = f({ key: 'pw', type: 'secret', required: true });
    expect(isSecret(s)).toBe(true);
    expect(isSecret(f({ key: 'x', type: 'string', encrypted: true }))).toBe(true);
    expect(validateField(s, '', create)?.key).toBe('form.required');
    expect(validateField(s, '', { isCreate: false, hasSecret: true })).toBeNull();
  });
});

describe('buildConfig', () => {
  it('convertit les nombres, omet les vides (donc un secret vide est conservé côté serveur)', () => {
    const fields = [f({ key: 'host', type: 'string' }), f({ key: 'port', type: 'number' }), f({ key: 'pw', type: 'secret' }), f({ key: 'tls', type: 'boolean' })];
    expect(buildConfig(fields, { host: 'h', port: '8006', pw: '', tls: true })).toEqual({ host: 'h', port: 8006, tls: true });
  });
});

const manifest: Manifest = {
  id: 'demo', version: '1.0.0', name: 'Demo',
  instanceConfig: { schema: [f({ key: 'url', type: 'url', required: true }), f({ key: 'token', type: 'secret', required: true })] },
};

describe('<SchemaForm>', () => {
  it('bloque l\'envoi tant que le formulaire est invalide, puis envoie le brouillon', async () => {
    const onSubmit = vi.fn();
    render(<SchemaForm moduleId="demo" manifest={manifest} onSubmit={onSubmit} onCancel={() => {}} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(3);

    await user.type(screen.getByLabelText(/^nom/i), ' srv-1 ');
    await user.type(screen.getByLabelText(/url/i), 'https://a.b');
    await user.type(screen.getByLabelText(/token/i), 'sekret');
    await user.type(screen.getByLabelText(/étiquettes/i), 'a, b ,');
    await user.click(screen.getByRole('button', { name: /enregistrer/i }));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'srv-1', enabled: true, tags: ['a', 'b'], config: { url: 'https://a.b', token: 'sekret' } });
  });

  it('en édition : le secret n\'est pas pré-rempli et peut rester vide', async () => {
    const onSubmit = vi.fn();
    const instance = { id: '1', moduleId: 'demo', name: 'x', enabled: true, tags: [], status: 'ok', config: { url: 'https://a.b', token: '********' } } as never;
    render(<SchemaForm moduleId="demo" manifest={manifest} instance={instance} onSubmit={onSubmit} onCancel={() => {}} />);
    const tok = screen.getByLabelText(/token/i) as HTMLInputElement;
    expect(tok.value).toBe('');
    expect(tok.type).toBe('password');
    await userEvent.setup().click(screen.getByRole('button', { name: /enregistrer/i }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]![0].config).toEqual({ url: 'https://a.b' }); // pas de token → conservé
  });

  it('affiche les erreurs de validation renvoyées par le serveur', () => {
    render(<SchemaForm moduleId="demo" manifest={manifest} serverError={new ApiError(400, 'Invalide', ['config.url: format'])} onSubmit={() => {}} onCancel={() => {}} />);
    expect(screen.getByText('config.url: format')).toBeInTheDocument();
  });
});
