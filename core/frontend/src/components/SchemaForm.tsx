import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { tm } from '../i18n';
import { Button, inputClass } from './ui';
import { CredentialSourcePicker } from './credentials/CredentialSourcePicker';
import { useVaultBindings } from './credentials/useVaultBindings';
import type { ApiError } from '../auth/session';
import type { FieldDef, Instance, Manifest } from '../types';

const DURATION = /^\d+(ms|s|m|h|d)$/;
export const isSecret = (f: FieldDef) => f.type === 'secret' || f.encrypted === true;

export type FieldError = { key: string; params?: Record<string, unknown> };
type Raw = string | boolean;

/** Validation d'un champ (pure) : retourne une clé i18n `form.*` ou null. */
export function validateField(f: FieldDef, raw: Raw | undefined, ctx: { isCreate: boolean; hasSecret: boolean }): FieldError | null {
  const empty = raw === undefined || raw === '';
  if (f.type === 'boolean') return null;
  if (empty) {
    if (isSecret(f)) return f.required && ctx.isCreate && !ctx.hasSecret ? { key: 'form.required' } : null;
    return f.required && f.default === undefined ? { key: 'form.required' } : null;
  }
  const s = String(raw);
  switch (f.type) {
    case 'number': {
      const n = Number(s);
      if (!Number.isFinite(n)) return { key: 'form.number' };
      if (f.min !== undefined && n < f.min) return { key: 'form.min', params: { min: f.min } };
      if (f.max !== undefined && n > f.max) return { key: 'form.max', params: { max: f.max } };
      return null;
    }
    case 'url':
      try { return ['http:', 'https:'].includes(new URL(s).protocol) ? null : { key: 'form.url' }; } catch { return { key: 'form.url' }; }
    case 'duration': return DURATION.test(s) ? null : { key: 'form.duration' };
    case 'select': return f.options?.includes(s) ? null : { key: 'form.select' };
    default: return null;
  }
}

/** Construit l'objet `config` envoyé à l'API. Secret vide = omis (le serveur conserve la valeur actuelle). */
export function buildConfig(fields: FieldDef[], values: Record<string, Raw>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.key];
    if (f.type === 'boolean') { out[f.key] = v === true; continue; }
    if (v === undefined || v === '') {
      // Champ vidé : envoyé tel quel (le serveur applique le défaut ou efface) ; sinon l'ancienne valeur survivrait à la modification.
      if (!isSecret(f)) out[f.key] = '';
      continue;
    }
    out[f.key] = f.type === 'number' ? Number(v) : String(v);
  }
  return out;
}

export interface InstanceDraft { name: string; enabled: boolean; tags: string[]; config: Record<string, unknown>; vaultBindings?: Record<string, string | null> }

interface Props {
  moduleId: string;
  manifest: Manifest;
  instance?: Instance | null;
  /** Valeurs initiales d'une création (ex. assistant de premier démarrage : IP détectée). */
  defaults?: { name?: string; config?: Record<string, unknown> };
  submitting?: boolean;
  serverError?: ApiError | null;
  onSubmit: (draft: InstanceDraft) => void;
  onCancel: () => void;
}

function initialValues(fields: FieldDef[], instance?: Instance | null, defaults?: Record<string, unknown>): Record<string, Raw> {
  const v: Record<string, Raw> = {};
  for (const f of fields) {
    if (isSecret(f)) { v[f.key] = ''; continue; } // un secret n'est jamais renvoyé par l'API (********)
    const cur = instance?.config?.[f.key] ?? (instance ? undefined : defaults?.[f.key] ?? f.default);
    v[f.key] = f.type === 'boolean' ? cur === true : cur === undefined || cur === null ? '' : String(cur);
  }
  return v;
}

/** Formulaire d'instance généré depuis `instanceConfig.schema` du manifeste (+ nom, activation, étiquettes). */
export function SchemaForm({ moduleId, manifest, instance, defaults, submitting, serverError, onSubmit, onCancel }: Props) {
  const { t } = useTranslation();
  const uid = useId();
  const fields = manifest.instanceConfig.schema;
  const isCreate = !instance;
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [enabled, setEnabled] = useState(instance?.enabled ?? true);
  const [tags, setTags] = useState((instance?.tags ?? []).join(', '));
  const [values, setValues] = useState(() => initialValues(fields, instance, defaults?.config));
  const [errors, setErrors] = useState<Record<string, FieldError>>({});

  const vault = useVaultBindings(instance);
  const hasSecret = (f: FieldDef) => !!instance && instance.config?.[f.key] !== undefined && isSecret(f);

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, FieldError> = {};
    if (!name.trim()) errs.__name = { key: 'form.required' };
    for (const f of fields) {
      if (vault.covers(f.key)) continue;
      const err = validateField(f, values[f.key], { isCreate, hasSecret: hasSecret(f) });
      if (err) errs[f.key] = err;
    }
    setErrors(errs);
    if (Object.keys(errs).length || vault.incomplete) return;
    onSubmit({
      ...vault.payload(),
      name: name.trim(), enabled,
      tags: tags.split(',').map((s) => s.trim()).filter(Boolean),
      config: buildConfig(fields.filter((f) => !vault.covers(f.key)), values),
    });
  }

  const errText = (k: string) => (errors[k] ? t(errors[k]!.key, { ...errors[k]!.params }) : null);
  const set = (key: string, v: Raw) => setValues((s) => ({ ...s, [key]: v }));

  const row = (id: string, label: string, control: React.ReactNode, err: string | null, hint?: string) => (
    <div className="flex flex-col gap-1" key={id}>
      <label htmlFor={`${uid}-${id}`} className="hud-label">{label}</label>
      {control}
      {hint && <span className="text-xs text-hud-muted">{hint}</span>}
      {err && <span id={`${uid}-${id}-err`} role="alert" className="text-xs text-hud-danger">{err}</span>}
    </div>
  );
  const aria = (id: string, hasErr: boolean) => ({ id: `${uid}-${id}`, 'aria-invalid': hasErr || undefined, 'aria-describedby': hasErr ? `${uid}-${id}-err` : undefined });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      {row('name', t('form.name'), <input {...aria('name', !!errors.__name)} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoComplete="off" />, errText('__name'))}

      <CredentialSourcePicker vault={vault} />

      {fields.map((f) => {
        if (vault.covers(f.key)) return null;
        const label = tm(moduleId, f.label, f.key) + (f.required ? ' *' : '');
        const err = errText(f.key);
        const a = aria(f.key, !!err);
        if (f.type === 'boolean') {
          return (
            <label key={f.key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" {...a} checked={values[f.key] === true} onChange={(e) => set(f.key, e.target.checked)} className="accent-[var(--hud-accent)]" />
              {label}
            </label>
          );
        }
        if (f.type === 'select') {
          return row(f.key, label, (
            <select {...a} className={inputClass} value={String(values[f.key] ?? '')} onChange={(e) => set(f.key, e.target.value)}>
              <option value="">—</option>
              {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ), err);
        }
        const secret = isSecret(f);
        const type = secret ? 'password' : f.type === 'number' ? 'number' : f.type === 'url' ? 'url' : 'text';
        return row(f.key, label, (
          <input {...a} type={type} className={inputClass} value={String(values[f.key] ?? '')} onChange={(e) => set(f.key, e.target.value)}
            autoComplete={secret ? 'new-password' : 'off'} min={f.min} max={f.max} step={f.type === 'number' ? 'any' : undefined}
            placeholder={secret && hasSecret(f) ? '••••••••' : f.type === 'duration' ? '30s' : undefined} />
        ), err, secret && hasSecret(f) ? t('instances.secretKeep') : undefined);
      })}

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="accent-[var(--hud-accent)]" />
        {t('instances.enabled')}
      </label>
      {row('tags', t('instances.tags'), <input {...aria('tags', false)} className={inputClass} value={tags} onChange={(e) => setTags(e.target.value)} />, null, t('instances.tagsHint'))}

      {serverError && (
        <div role="alert" className="rounded-md border border-hud-danger/60 bg-hud-danger/10 p-2 text-xs text-hud-danger">
          <p>{serverError.message}</p>
          {serverError.details.length > 0 && (
            <>
              <p className="mt-1">{t('form.serverErrors')}</p>
              <ul className="list-disc pl-4">{serverError.details.map((d) => <li key={d}>{d}</li>)}</ul>
            </>
          )}
        </div>
      )}

      <div className="mt-1 flex justify-end gap-2">
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
        <Button type="submit" variant="primary" disabled={submitting || vault.incomplete}>{t('common.save')}</Button>
      </div>
    </form>
  );
}
