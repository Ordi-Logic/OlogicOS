import { VisibilityPicker } from '../../components/VisibilityPicker';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, inputClass } from '../../components/ui';
import { TotpImport } from './TotpImport';
import type { OtpauthFields } from './otpauth';
import { CREDENTIAL_TYPES, TOTP_FIELDS, TYPE_FIELDS, copyText, vaultApi, type Credential, type CredentialType, type FieldSpec } from './api';

interface Props {
  /** Absent : création. Présent : édition des métadonnées et, sur demande, rotation du secret. */
  credential?: Credential | null;
  /** Restreint les types proposés à la création (ex. types acceptés par un module). */
  allowedTypes?: CredentialType[];
  isAdmin: boolean;
  /** Coffre personnel d'un lecteur : types restreints, jamais partagé. */
  personal?: boolean;
  onSaved: (c: Credential) => void;
  onClose: () => void;
}

/** Types que l'extension navigateur sait remplir. */
const WEB_TYPES: CredentialType[] = ['username_password', 'totp'];
const PERSONAL_TYPES: CredentialType[] = ['username_password', 'totp', 'secure_note'];
const FOLDERS = ['infrastructure', 'network', 'databases', 'emergency'] as const;
const CHARSETS = ['lower', 'upper', 'digits', 'symbols'] as const;
const list = (s: string, sep: RegExp) => s.split(sep).map((x) => x.trim()).filter(Boolean);

/** Création / édition d'une entrée du coffre. Sans `<form>` : la modale peut s'ouvrir depuis un formulaire d'instance. */
export function CredentialModal({ credential, allowedTypes, isAdmin, personal = false, onSaved, onClose }: Props) {
  const { t } = useTranslation();
  const uid = useId();
  const types = allowedTypes?.length ? allowedTypes : personal ? PERSONAL_TYPES : [...CREDENTIAL_TYPES];
  const [type, setType] = useState<CredentialType>(credential?.type ?? types[0]!);
  const [rotate, setRotate] = useState(!credential);
  const [payload, setPayload] = useState<Record<string, string>>({});
  // TOTP facultatif d'un `username_password` : indépendant de la rotation du mot de passe.
  const [totp, setTotp] = useState<Record<string, string>>({});
  const [removeTotp, setRemoveTotp] = useState(false);
  const [meta, setMeta] = useState({
    label: credential?.label ?? '', folder: credential?.folder ?? '', description: credential?.description ?? '',
    tags: (credential?.tags ?? []).join(', '), expiresAt: credential?.expiresAt?.slice(0, 10) ?? '',
    rotationReminderDays: credential?.rotationReminderDays ? String(credential.rotationReminderDays) : '',
  });
  const [access, setAccess] = useState({
    operatorReveal: credential?.accessControl.allowedRoles.includes('operator') ?? false,
    blind: credential?.accessControl.allowBlindUseForOperators ?? false,
    targets: (credential?.accessControl.allowedTargets ?? []).join('\n'),
  });
  const [visibility, setVisibility] = useState<'private' | 'shared'>(credential?.visibility ?? 'private');
  const canShare = !personal && (!credential || credential.canShare === true);
  const [urls, setUrls] = useState((credential?.urls ?? []).join('\n'));
  const [gen, setGen] = useState<{ length: number; charsets: string[] }>({ length: 24, charsets: [...CHARSETS] });
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fields = TYPE_FIELDS[type];
  const showAccess = isAdmin && (!credential || credential.canManageAccess);
  const complete = !!meta.label.trim() && (!rotate || fields.every((f) => !f.required || (payload[f.key] ?? '') !== '' || f.kind === 'select'));
  const set = (k: string, v: string) => { setPayload((p) => ({ ...p, [k]: v })); setCopied(false); };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : t('common.error')); } finally { setBusy(false); }
  };

  const valuesOf = (specs: FieldSpec[], values: Record<string, string>) => Object.fromEntries(specs
    .map((f) => [f.key, values[f.key] ?? (f.kind === 'select' ? f.options![0]! : '')] as const)
    .filter(([, v]) => v !== ''));

  const importTotp = ({ account, issuer, ...key }: OtpauthFields) => {
    if (type === 'username_password') { setTotp(key as Record<string, string>); setRemoveTotp(false); return; }
    setPayload({ ...key, ...(account ? { account } : {}), ...(issuer ? { issuer } : {}) } as Record<string, string>);
    const suggested = [issuer, account].filter(Boolean).join(' - ').slice(0, 120);
    if (suggested) setMeta((m) => (m.label.trim() ? m : { ...m, label: suggested }));
  };

  const save = () => run(async () => {
    const body: Record<string, unknown> = {
      label: meta.label.trim(), folder: meta.folder.trim(), description: meta.description, tags: list(meta.tags, /,/),
      expiresAt: meta.expiresAt ? new Date(`${meta.expiresAt}T23:59:59`).toISOString() : null,
      rotationReminderDays: meta.rotationReminderDays ? Number(meta.rotationReminderDays) : null,
    };
    if (canShare && (!credential || visibility !== (credential.visibility ?? 'private'))) body.visibility = visibility;
    if (showAccess) body.accessControl = { allowedRoles: access.operatorReveal ? ['admin', 'operator'] : ['admin'], allowBlindUseForOperators: access.blind, allowedTargets: list(access.targets, /[\s,]+/) };
    if (WEB_TYPES.includes(type)) body.urls = list(urls, /\s+/);
    if (rotate) body.secretPayload = valuesOf(fields, payload);
    if (type === 'username_password') {
      if (totp.totpSecret) body.totp = valuesOf(TOTP_FIELDS, totp);
      else if (removeTotp) body.totp = null;
    }
    onSaved(credential ? await vaultApi.update(credential.id, body) : await vaultApi.create({ ...body, type }));
  });

  const generatePassword = (key: string) => run(async () => {
    const { password } = await vaultApi.password(gen.length, gen.charsets);
    set(key, password); setShow(true);
  });
  const generateKey = (algorithm: 'ed25519' | 'rsa') => run(async () => {
    const k = await vaultApi.sshKey(algorithm);
    setPayload((p) => ({ ...p, privateKey: k.privateKey, publicKey: k.publicKey, passphrase: '' }));
    setCopied(false);
  });

  const control = (f: FieldSpec, values = payload, change = set) => {
    const id = `${uid}-${f.key}`;
    const value = values[f.key] ?? '';
    if (f.kind === 'select') {
      return <select id={id} className={inputClass} value={value || f.options![0]} onChange={(e) => change(f.key, e.target.value)}>{f.options!.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
    }
    if (f.kind === 'multiline') {
      return <textarea id={id} className={`${inputClass} min-h-24 font-mono text-xs`} value={value} spellCheck={false} autoComplete="off" onChange={(e) => change(f.key, e.target.value)} />;
    }
    return <input id={id} className={inputClass} type={f.kind === 'secret' && !show ? 'password' : 'text'} value={value} spellCheck={false} autoComplete={f.kind === 'secret' ? 'new-password' : 'off'} placeholder={f.key === 'totpPeriod' ? '30' : undefined} onChange={(e) => change(f.key, e.target.value)} />;
  };
  const metaField = (key: keyof typeof meta, props: React.InputHTMLAttributes<HTMLInputElement> = {}, required = false) => (
    <div className="flex flex-col gap-1">
      <label className="hud-label" htmlFor={`${uid}-m-${key}`}>{t(`vault.form.${key}`)}{required ? ' *' : ''}</label>
      <input id={`${uid}-m-${key}`} className={inputClass} value={meta[key]} autoComplete="off" onChange={(e) => setMeta((m) => ({ ...m, [key]: e.target.value }))} {...props} />
    </div>
  );

  return (
    <Modal wide title={credential ? t('vault.form.editTitle', { label: credential.label }) : t('vault.form.createTitle')} onClose={onClose}>
      <div className="flex flex-col gap-3" data-testid="vault-form">
        {metaField('label', { maxLength: 120, placeholder: t('vault.form.labelPlaceholder') }, true)}
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label className="hud-label" htmlFor={`${uid}-type`}>{t('vault.form.type')}</label>
            <select id={`${uid}-type`} className={inputClass} value={type} disabled={!!credential} onChange={(e) => { setType(e.target.value as CredentialType); setPayload({}); setTotp({}); }}>
              {(credential ? [credential.type] : types).map((k) => <option key={k} value={k}>{t(`vault.types.${k}`)}</option>)}
            </select>
          </div>
          {metaField('folder', { maxLength: 80, list: `${uid}-folders` })}
          <datalist id={`${uid}-folders`}>{FOLDERS.map((k) => <option key={k} value={t(`vault.folders.${k}`)} />)}</datalist>
        </div>

        <fieldset className="flex flex-col gap-3 rounded-md border border-hud-border p-3">
          <legend className="hud-label px-1">{t('vault.form.secret')}</legend>
          {credential && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={rotate} onChange={(e) => { setRotate(e.target.checked); setPayload({}); }} className="accent-[var(--hud-accent)]" />
              {t('vault.form.rotate')}
            </label>
          )}
          {credential && rotate && credential.usageCount > 0 && <p className="text-xs text-hud-warn">{t('vault.form.rotateWarning', { count: credential.usageCount })}</p>}
          {rotate && type === 'totp' && <TotpImport onImport={importTotp} />}
          {rotate && fields.map((f) => (
            <div key={f.key} className="flex flex-col gap-1">
              <label className="hud-label" htmlFor={`${uid}-${f.key}`}>{t(`vault.fields.${f.key}`)}{f.required ? ' *' : ''}</label>
              {control(f)}
              {f.kind === 'secret' && f.key === 'password' && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Button disabled={busy || !gen.charsets.length} onClick={() => void generatePassword(f.key)}>{t('vault.form.generatePassword')}</Button>
                  <label className="flex items-center gap-1">{t('vault.form.length')}
                    <input className={`${inputClass} !w-16`} type="number" min={16} max={64} value={gen.length} onChange={(e) => setGen((g) => ({ ...g, length: Math.min(64, Math.max(16, Math.trunc(Number(e.target.value)) || 16)) }))} />
                  </label>
                  {CHARSETS.map((c) => (
                    <label key={c} className="flex items-center gap-1">
                      <input type="checkbox" checked={gen.charsets.includes(c)} onChange={(e) => setGen((g) => ({ ...g, charsets: e.target.checked ? [...g.charsets, c] : g.charsets.filter((x) => x !== c) }))} className="accent-[var(--hud-accent)]" />
                      {t(`vault.charsets.${c}`)}
                    </label>
                  ))}
                </div>
              )}
              {f.key === 'publicKey' && payload.publicKey && (
                <div><Button onClick={() => void copyText(payload.publicKey!).then(setCopied)}>{copied ? t('vault.copied') : t('vault.form.copyPublicKey')}</Button></div>
              )}
            </div>
          ))}
          {rotate && type === 'ssh_key' && (
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => void generateKey('ed25519')}>{t('vault.form.generateEd25519')}</Button>
              <Button disabled={busy} onClick={() => void generateKey('rsa')}>{t('vault.form.generateRsa')}</Button>
            </div>
          )}
          {rotate && fields.some((f) => f.kind === 'secret') && (
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} className="accent-[var(--hud-accent)]" />{t('vault.form.showValues')}</label>
          )}
        </fieldset>

        {type === 'username_password' && (
          <fieldset className="flex flex-col gap-3 rounded-md border border-hud-border p-3">
            <legend className="hud-label px-1">{t('vault.totp.optional')}</legend>
            {credential?.hasTotp && (
              <>
                <p className="text-xs text-hud-muted">{t('vault.totp.configured')}</p>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={removeTotp} onChange={(e) => { setRemoveTotp(e.target.checked); setTotp({}); }} className="accent-[var(--hud-accent)]" />
                  {t('vault.totp.remove')}
                </label>
              </>
            )}
            {!removeTotp && (
              <>
                <TotpImport onImport={importTotp} />
                {TOTP_FIELDS.map((f) => (
                  <div key={f.key} className="flex flex-col gap-1">
                    <label className="hud-label" htmlFor={`${uid}-${f.key}`}>{t(`vault.fields.${f.key}`)}</label>
                    {control(f, totp, (k, v) => setTotp((p) => ({ ...p, [k]: v })))}
                  </div>
                ))}
                {totp.totpSecret && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} className="accent-[var(--hud-accent)]" />{t('vault.form.showValues')}</label>}
              </>
            )}
          </fieldset>
        )}

        {WEB_TYPES.includes(type) && (
          <div className="flex flex-col gap-1">
            <label className="hud-label" htmlFor={`${uid}-urls`}>{t('vault.form.urls')}</label>
            <textarea id={`${uid}-urls`} className={`${inputClass} min-h-16 font-mono text-xs`} value={urls} spellCheck={false} placeholder="https://exemple.fr" onChange={(e) => setUrls(e.target.value)} />
            <p className="text-xs text-hud-muted">{t('vault.form.urlsHint')}</p>
          </div>
        )}

        {metaField('description', { maxLength: 1000 })}
        {metaField('tags')}
        <div className="grid grid-cols-2 gap-3">
          {metaField('expiresAt', { type: 'date' })}
          {metaField('rotationReminderDays', { type: 'number', min: 1, max: 365, placeholder: '14' })}
        </div>

        {canShare && <VisibilityPicker value={visibility} onChange={setVisibility} hintKey="visibility.vaultHint" />}

        {showAccess && (
          <fieldset className="flex flex-col gap-2 rounded-md border border-hud-border p-3">
            <legend className="hud-label px-1">{t('vault.access.title')}</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={access.operatorReveal} onChange={(e) => setAccess((a) => ({ ...a, operatorReveal: e.target.checked }))} className="accent-[var(--hud-accent)]" />
              {t('vault.access.operatorReveal')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={access.blind} onChange={(e) => setAccess((a) => ({ ...a, blind: e.target.checked }))} className="accent-[var(--hud-accent)]" />
              {t('vault.access.blind')}
            </label>
            <label className="hud-label" htmlFor={`${uid}-targets`}>{t('vault.access.targets')}</label>
            <textarea id={`${uid}-targets`} className={`${inputClass} min-h-16 font-mono text-xs`} value={access.targets} spellCheck={false} placeholder={'192.168.10.0/24\nsw-core.lan'} onChange={(e) => setAccess((a) => ({ ...a, targets: e.target.value }))} />
            <p className="text-xs text-hud-muted">{t('vault.access.targetsHint')}</p>
          </fieldset>
        )}

        {error && <p role="alert" className="text-xs text-hud-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={busy || !complete} onClick={() => void save()}>{t('common.save')}</Button>
        </div>
      </div>
    </Modal>
  );
}
