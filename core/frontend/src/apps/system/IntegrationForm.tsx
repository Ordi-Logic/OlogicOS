import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Button, Modal, inputClass } from '../../components/ui';
import { Field, Notice } from './shared';
import { ApiError } from '../../auth/session';
import type { DriverDef, DriverField, Integration, IntegrationCategory } from './integrationsApi';

const MASK = '********';
const MULTILINE = new Set(['serviceAccountJson', 'privateKey']);
type Values = Record<string, string | number | boolean>;

/** Message traduit pour un détail serveur « champ: code ». */
function detailText(t: TFunction, d: string) {
  const [key, code] = d.split(': ');
  return `${t(`system.integrations.fields.${key}`, { defaultValue: key })} — ${t(`system.integrations.errorCodes.${code}`, { defaultValue: code ?? d })}`;
}

export default function IntegrationForm({ drivers, category, initial, onSubmit, onClose, pending, error }: {
  drivers: DriverDef[]; category: IntegrationCategory; initial?: Integration;
  onSubmit: (body: Record<string, unknown>) => void; onClose: () => void; pending: boolean; error: unknown;
}) {
  const { t } = useTranslation();
  const choices = drivers.filter((d) => d.category === category);
  const [driver, setDriver] = useState(initial?.driver ?? choices[0]?.driver ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [isDefault, setIsDefault] = useState(initial?.isDefault ?? false);
  const [values, setValues] = useState<Values>(() => {
    const v: Values = {};
    for (const f of drivers.find((d) => d.driver === (initial?.driver ?? choices[0]?.driver))?.fields ?? []) {
      if (f.type === 'secret') v[f.key] = '';
      else v[f.key] = initial?.config[f.key] ?? f.default ?? (f.type === 'boolean' ? false : '');
    }
    return v;
  });
  const def = drivers.find((d) => d.driver === driver);
  const editing = !!initial;

  function changeDriver(next: string) {
    setDriver(next);
    const v: Values = {};
    for (const f of drivers.find((d) => d.driver === next)?.fields ?? []) v[f.key] = f.type === 'secret' ? '' : f.default ?? (f.type === 'boolean' ? false : '');
    setValues(v);
  }
  const set = (k: string, v: string | number | boolean) => setValues((s) => ({ ...s, [k]: v }));

  function submit() {
    const config: Record<string, unknown> = {};
    for (const f of def?.fields ?? []) {
      const v = values[f.key];
      if (f.type === 'secret') { if (v !== '') config[f.key] = v; else if (!editing && !f.required) continue; }
      else if (f.type === 'number') { if (v !== '') config[f.key] = Number(v); }
      else if (v !== '' || editing) config[f.key] = v;
    }
    onSubmit(editing ? { name, config, ...(isDefault && !initial.isDefault ? { isDefault: true } : {}) } : { name, driver, config, isDefault });
  }

  const input = (f: DriverField) => {
    const id = `int-${f.key}`;
    const v = values[f.key];
    if (f.type === 'boolean') return <label className="flex items-center gap-2 text-sm"><input id={id} type="checkbox" checked={v === true} onChange={(e) => set(f.key, e.target.checked)} className="accent-[var(--hud-accent)]" />{t(`system.integrations.fields.${f.key}`, { defaultValue: f.key })}</label>;
    if (f.type === 'select') return <select id={id} className={inputClass} value={String(v)} onChange={(e) => set(f.key, e.target.value)}>{f.options?.map((o) => <option key={o} value={o}>{t(`system.integrations.options.${f.key}.${o}`, { defaultValue: o })}</option>)}</select>;
    if (f.type === 'textarea' || (f.type === 'secret' && MULTILINE.has(f.key))) {
      return <textarea id={id} className={`${inputClass} font-mono`} rows={4} value={String(v)} autoComplete="off" spellCheck={false} placeholder={f.type === 'secret' && editing && initial?.config[f.key] === MASK ? MASK : ''} onChange={(e) => set(f.key, e.target.value)} />;
    }
    if (f.type === 'secret') return <input id={id} type="password" className={inputClass} value={String(v)} autoComplete="new-password" placeholder={editing && initial?.config[f.key] === MASK ? MASK : ''} onChange={(e) => set(f.key, e.target.value)} />;
    if (f.type === 'number') return <input id={id} type="number" className={inputClass} value={String(v)} min={f.min} max={f.max} onChange={(e) => set(f.key, e.target.value === '' ? '' : Number(e.target.value))} />;
    return <input id={id} className={inputClass} value={String(v)} maxLength={f.max ?? 500} autoComplete="off" onChange={(e) => set(f.key, e.target.value)} />;
  };

  const missing = !name.trim() || (def?.fields ?? []).some((f) => f.required && f.type !== 'secret' && String(values[f.key] ?? '') === '')
    || (!editing && (def?.fields ?? []).some((f) => f.required && f.type === 'secret' && values[f.key] === ''));
  const details = error instanceof ApiError ? error.details : [];

  return (
    <Modal wide title={editing ? t('system.integrations.editTitle', { name: initial.name }) : t('system.integrations.createTitle')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (!missing) submit(); }}>
        <Field label={t('system.integrations.name')}><input className={inputClass} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('system.integrations.driver')}>
          <select className={inputClass} value={driver} disabled={editing} onChange={(e) => changeDriver(e.target.value)}>
            {choices.map((d) => <option key={d.driver} value={d.driver}>{t(`system.integrations.drivers.${d.driver}`, { defaultValue: d.driver })}</option>)}
          </select>
        </Field>
        {(def?.fields ?? []).map((f) => (
          f.type === 'boolean' ? <div key={f.key}>{input(f)}</div>
            : <Field key={f.key} label={`${t(`system.integrations.fields.${f.key}`, { defaultValue: f.key })}${f.required ? ' *' : ''}`} hint={t(`system.integrations.hints.${f.key}`, { defaultValue: '' }) || (f.type === 'secret' && editing ? t('system.integrations.secretKeep') : undefined)}>{input(f)}</Field>
        ))}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isDefault} disabled={initial?.isDefault} onChange={(e) => setIsDefault(e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.integrations.setDefault')}</label>
        {!!error && <Notice kind="error">{details.length ? details.map((d) => detailText(t, d)).join(' · ') : t(`system.integrations.errors.${(error as Error).message}`, { defaultValue: t('system.errors.generic') })}</Notice>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={missing || pending}>{t('common.save')}</Button></div>
      </form>
    </Modal>
  );
}
