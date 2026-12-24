import { useState } from 'react';
import { Button, IconButton, inputClass } from '@ologicos/sdk';
import { METHODS, type ComposeMethod, type DockerMethod, type Method, type NativeMethod, type PackageStep, type Recipe, type WindowsMethod } from '../api';
import { Alert, Check, Field, useT } from '../common';
import { CommandList, KeyValues, ListInput, ReadyInput, VarInput } from './inputs';
import { addPort, blank, missingEnv, numericParams, type Variable } from './model';

interface Props { recipe: Recipe; onChange: (r: Recipe) => void; vars: Variable[] }
/** Une clé vidée disparaît de la recette : le serveur refuse les blocs vides. */
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length) && !(v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length))) as T;

function Docker({ recipe, onChange, vars }: Props) {
  const { t } = useT(); const d = recipe.docker!;
  const set = (p: Partial<DockerMethod>, base = recipe) => onChange({ ...base, docker: clean({ ...d, ...p }) as DockerMethod });
  const ports = d.ports ?? []; const volumes = d.volumes ?? [];
  const selects = (recipe.params ?? []).filter((p) => p.type === 'select');
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('editor.image')} hint={t('editor.imageHint')}><input spellCheck={false} placeholder="grafana/grafana-oss" className={`${inputClass} font-mono text-xs`} value={d.image} onChange={(e) => {
          const m = /^(.+?):([A-Za-z0-9._-]+)$/.exec(e.target.value.trim()); // « image:tag » collé d'un bloc
          set(m ? { image: m[1]!, tag: m[2]! } : { image: e.target.value.trim() });
        }} /></Field>
        <Field label={t('editor.tag')} hint={selects.length ? t('editor.tagHint') : undefined}><input list="app-catalog-tags" spellCheck={false} className={`${inputClass} font-mono text-xs`} value={d.tag} onChange={(e) => set({ tag: e.target.value.trim() })} /></Field>
        <datalist id="app-catalog-tags"><option value="latest" />{selects.map((p) => <option key={p.key} value={`{{param.${p.key}}}`} />)}</datalist>
      </div>
      <div className="flex flex-col gap-2"><span className="hud-label">{t('editor.ports')}</span>
        {ports.map((p, i) => {
          const upd = (x: Partial<typeof p>) => set({ ports: ports.map((y, j) => (j === i ? { ...y, ...x } : y)) });
          return (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <Field label={t('editor.containerPort')} className="w-32"><input type="number" min={1} max={65535} className={inputClass} value={p.container} onChange={(e) => upd({ container: Number(e.target.value) })} /></Field>
              <Field label={t('editor.protocol')} className="w-24"><select className={inputClass} value={p.protocol ?? 'tcp'} onChange={(e) => upd({ protocol: e.target.value as 'tcp' | 'udp' })}><option value="tcp">TCP</option><option value="udp">UDP</option></select></Field>
              <Field label={t('editor.publishedBy')} className="flex-1"><select className={inputClass} value={p.key} onChange={(e) => upd({ key: e.target.value })}>{!numericParams(recipe).some((x) => x.key === p.key) && <option value={p.key}>{p.key || '—'}</option>}{numericParams(recipe).map((x) => <option key={x.key} value={x.key}>{x.key}</option>)}</select></Field>
              <IconButton icon="trash" label={t('editor.removeItem', { item: p.container })} onClick={() => set({ ports: ports.filter((_, j) => j !== i) })} />
            </div>
          );
        })}
        <Button className="self-start" onClick={() => { const n = addPort(recipe, 80); set({ ports: [...ports, { container: 80, key: n.key }], ...(ports.length ? {} : { ready: { type: 'tcp', portKey: n.key, timeoutSec: 120 } }) }, n.recipe); }}>{t('editor.addPublished')}</Button>
      </div>
      <div className="flex flex-col gap-2"><span className="hud-label">{t('editor.volumes')}</span>
        {volumes.map((v, i) => (
          <div key={i} className="flex items-end gap-2">
            <Field label={t('editor.volumeName')} className="w-1/3"><input spellCheck={false} className={`${inputClass} font-mono text-xs`} value={v.name} onChange={(e) => set({ volumes: volumes.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /></Field>
            <Field label={t('editor.volumePath')} className="flex-1"><input spellCheck={false} className={`${inputClass} font-mono text-xs`} value={v.path} onChange={(e) => set({ volumes: volumes.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)) })} /></Field>
            <IconButton icon="trash" label={t('editor.removeItem', { item: v.name })} onClick={() => set({ volumes: volumes.filter((_, j) => j !== i) })} />
          </div>
        ))}
        <Button className="self-start" onClick={() => set({ volumes: [...volumes, { name: volumes.length ? `data${volumes.length + 1}` : 'data', path: '/data' }] })}>{t('editor.addVolume')}</Button>
      </div>
      <KeyValues label={t('editor.env')} add={t('editor.addEnv')} value={d.env} vars={vars} onChange={(env) => set({ env })} />
      <CommandList label={t('editor.command')} add={t('editor.addArgument')} value={d.command} vars={vars} onChange={(command) => set({ command })} />
      <ReadyInput recipe={recipe} value={d.ready} onChange={(ready) => set({ ready })} />
    </>
  );
}

function Compose({ recipe, onChange, vars }: Props) {
  const { t } = useT(); const c = recipe.compose!;
  const set = (p: Partial<ComposeMethod>, base = recipe) => onChange({ ...base, compose: { ...clean({ ...c, ...p }), yaml: p.yaml ?? c.yaml } as ComposeMethod });
  const missing = missingEnv(c.yaml, c.env);
  const declare = () => {
    // Une variable de port devient un paramètre numérique, un mot de passe un secret généré : il ne reste qu'à vérifier.
    let r = recipe; const env = { ...c.env };
    for (const k of missing) {
      if (/PORT$/i.test(k)) { const def = Number(new RegExp(`\\$\\{${k}\\}:(\\d+)`).exec(c.yaml)?.[1] ?? 8080); const n = addPort(r, def); r = n.recipe; env[k] = `{{param.${n.key}}}`; }
      else if (/(PASSWORD|PASSWD|SECRET|TOKEN)/i.test(k)) { const key = k.toLowerCase().replace(/_([a-z0-9])/g, (_m, x: string) => x.toUpperCase()).replace(/[^A-Za-z0-9]/g, '').slice(0, 31); if (!r.generated?.some((g) => g.key === key)) r = { ...r, generated: [...(r.generated ?? []), { key, kind: 'password', length: 24 }] }; env[k] = `{{secret.${key}}}`; }
      else env[k] = '';
    }
    set({ env }, r);
  };
  return (
    <>
      <Field label={t('editor.yaml')} hint={t('editor.yamlHint')}><textarea rows={16} spellCheck={false} maxLength={65536} className={`${inputClass} font-mono text-xs`} value={c.yaml} onChange={(e) => set({ yaml: e.target.value })} /></Field>
      {missing.length > 0 && <div data-testid="missing-env" className="flex flex-wrap items-center gap-2 rounded-md border border-hud-warn/60 bg-hud-warn/10 p-2 text-xs text-hud-warn"><span className="flex-1">{t('editor.missingEnv', { list: missing.join(', ') })}</span><Button onClick={declare}>{t('editor.declareEnv')}</Button></div>}
      <KeyValues label={t('editor.composeEnv')} add={t('editor.addEnv')} value={c.env} vars={vars} onChange={(env) => set({ env })} />
      <Check label={t('editor.socket')} hint={t('editor.socketHint')} checked={c.requiresDockerSocket === true} onChange={(v) => set({ requiresDockerSocket: v || undefined })} />
      <ReadyInput recipe={recipe} value={c.ready} onChange={(ready) => set({ ready })} />
    </>
  );
}

function Native({ recipe, onChange, vars }: Props) {
  const { t } = useT(); const n = recipe.native!;
  // `apt`, `dnf` et `script` restent présents même vides tant que l'option est cochée.
  const set = (p: Partial<NativeMethod>) => { const m = { ...n, ...p }; const keep = { apt: m.apt, dnf: m.dnf, script: m.script }; onChange({ ...recipe, native: { ...clean({ ...m, apt: undefined, dnf: undefined, script: undefined }), ...Object.fromEntries(Object.entries(keep).filter(([, v]) => v)) } as NativeMethod }); };
  const family = (k: 'apt' | 'dnf') => {
    const v = n[k]; const upd = (p: Partial<PackageStep>) => set({ [k]: { ...(p.preInstall?.length === 0 ? { packages: v!.packages } : v), ...(p.preInstall?.length === 0 ? {} : p) } as PackageStep });
    return (
      <div className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-bg/40 p-2">
        <Check label={t(`editor.${k}`)} checked={!!v} onChange={(on) => set({ [k]: on ? { packages: [] } : undefined })} />
        {v && <>
          <div className="flex flex-col gap-1"><span className="hud-label">{t('editor.packages')}</span><ListInput label={`${t('editor.packages')} (${k})`} placeholder="nginx" value={v.packages ?? []} onChange={(packages) => upd({ packages })} /></div>
          <CommandList label={t('editor.preInstall')} add={t('editor.addCommand')} value={v.preInstall} vars={vars} onChange={(preInstall) => upd({ preInstall })} />
        </>}
      </div>
    );
  };
  return (
    <>
      <Alert tone="warn">{t('editor.rootWarning')}</Alert>
      {family('apt')}{family('dnf')}
      <div className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-bg/40 p-2">
        <Check label={t('editor.script')} hint={t('editor.scriptHint')} checked={!!n.script} onChange={(on) => set({ script: on ? { url: '' } : undefined })} />
        {n.script && <input aria-label={t('editor.script')} placeholder="https://get.exemple.org/install.sh" spellCheck={false} className={`${inputClass} font-mono text-xs`} value={n.script.url} onChange={(e) => set({ script: { url: e.target.value.trim() } })} />}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('editor.detect')} hint={t('editor.detectHint')}><ListInput label={t('editor.detect')} value={([] as string[]).concat(n.detect ?? [])} onChange={(d) => set({ detect: d })} /></Field>
        <Field label={t('editor.services')} hint={t('editor.servicesHint')}><ListInput label={t('editor.services')} value={n.services ?? []} onChange={(services) => set({ services })} /></Field>
      </div>
      <CommandList label={t('editor.setup')} add={t('editor.addCommand')} value={n.setup} vars={vars} onChange={(setup) => set({ setup })} />
      <p className="text-xs text-hud-muted">{t('editor.setupHint')}</p>
      <ReadyInput recipe={recipe} value={n.ready} onChange={(ready) => set({ ready })} />
    </>
  );
}

function Windows({ recipe, onChange, vars }: Props) {
  const { t } = useT(); const w = recipe.windows!; const i = w.installer;
  const set = (p: Partial<WindowsMethod>) => onChange({ ...recipe, windows: clean({ ...w, ...p }) as WindowsMethod });
  const inst = (p: Partial<NonNullable<typeof i>>) => set({ installer: { ...i!, ...p } });
  return (
    <>
      <Alert tone="warn">{t('editor.adminWarning')}</Alert>
      <div className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-bg/40 p-2">
        <Check label={t('editor.installer')} checked={!!i} onChange={(on) => set({ installer: on ? { url: '', sha256: '', type: 'msi', args: [] } : undefined })} />
        {i && <>
          <Field label={t('editor.installerUrl')}><input placeholder="https://" spellCheck={false} className={`${inputClass} font-mono text-xs`} value={i.url} onChange={(e) => inst({ url: e.target.value.trim(), ...(/\.(msi|exe)$/i.test(e.target.value.trim()) ? { type: e.target.value.trim().slice(-3).toLowerCase() as 'msi' | 'exe' } : {}) })} /></Field>
          <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
            <Field label="SHA-256" hint={t('editor.shaHint')}><input spellCheck={false} maxLength={64} aria-invalid={!!i.sha256 && !/^[A-Fa-f0-9]{64}$/.test(i.sha256)} className={`${inputClass} font-mono text-xs`} value={i.sha256} onChange={(e) => inst({ sha256: e.target.value.trim() })} /></Field>
            <Field label={t('editor.type')}><select className={inputClass} value={i.type} onChange={(e) => inst({ type: e.target.value as 'msi' | 'exe' })}><option value="msi">MSI</option><option value="exe">EXE</option></select></Field>
          </div>
          <CommandList label={t('editor.args')} add={t('editor.addArgument')} value={i.args} vars={vars} onChange={(args) => inst({ args })} />
          <p className="text-xs text-hud-muted">{t(i.type === 'msi' ? 'editor.argsMsi' : 'editor.argsExe')}</p>
        </>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('editor.winDetect')} hint={t('editor.detectHint')}><ListInput label={t('editor.winDetect')} value={w.detect ?? []} onChange={(detect) => set({ detect })} /></Field>
        <Field label={t('editor.services')} hint={t('editor.servicesHint')}><ListInput label={t('editor.services')} value={w.services ?? []} onChange={(services) => set({ services })} /></Field>
      </div>
      <fieldset className="flex flex-col gap-1"><legend className="hud-label">{t('editor.openPorts')}</legend>
        {numericParams(recipe).length === 0 && <p className="text-xs text-hud-muted">{t('editor.noPortParam')}</p>}
        {numericParams(recipe).map((p) => <Check key={p.key} label={p.key} checked={!!w.openPorts?.includes(p.key)} onChange={(on) => set({ openPorts: on ? [...(w.openPorts ?? []), p.key] : (w.openPorts ?? []).filter((x) => x !== p.key) })} />)}
      </fieldset>
      <CommandList label={t('editor.powershell')} add={t('editor.addCommand')} value={w.setup} vars={vars} onChange={(setup) => set({ setup })} />
      <p className="text-xs text-hud-muted">{t('editor.powershellHint')}</p>
      <ReadyInput recipe={recipe} value={w.ready} onChange={(ready) => set({ ready })} />
    </>
  );
}

const FORMS = { docker: Docker, compose: Compose, native: Native, windows: Windows };

export function Platforms(props: Props) {
  const { recipe, onChange } = props; const { t } = useT();
  const [tab, setTab] = useState<Method>(() => METHODS.find((m) => recipe[m]) ?? 'docker');
  const Form = FORMS[tab]; const active = !!recipe[tab];
  const lxc = recipe.lxc ?? {}; const setLxc = (k: 'cores' | 'memoryMiB' | 'diskGiB', v: string) => { const next = clean({ ...lxc, [k]: v === '' ? undefined : Number(v) }); onChange({ ...recipe, lxc: Object.keys(next).length ? next : undefined }); };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-hud-muted">{t('editor.platformsHint')}</p>
      <div role="tablist" aria-label={t('editor.step.platforms')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {METHODS.map((m) => <button key={m} type="button" role="tab" aria-selected={tab === m} onClick={() => setTab(m)} className={`flex items-center gap-1.5 px-3 py-1.5 text-sm ${tab === m ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}><span aria-hidden="true" className={`h-2 w-2 rounded-full ${recipe[m] ? 'bg-hud-ok' : 'bg-hud-border'}`} />{t(`method.${m}`)}</button>)}
      </div>
      <div role="tabpanel" className="flex flex-col gap-4">
        <Check label={t('editor.enable', { method: t(`method.${tab}`) })} hint={t(`editor.where.${tab}`)} checked={active} onChange={(on) => {
          if (on) { onChange({ ...recipe, [tab]: blank(tab) }); return; }
          const { [tab]: _drop, ...rest } = recipe; onChange(rest);
        }} />
        {active && <Form key={tab} {...props} />}
      </div>
      {(recipe.docker || recipe.compose || recipe.native) && (
        <fieldset className="rounded-md border border-hud-border p-2"><legend className="px-1 text-xs font-medium">{t('editor.lxc')}</legend>
          <p className="mb-2 text-xs text-hud-muted">{t('editor.lxcHint')}</p>
          <div className="grid grid-cols-3 gap-2">{([['cores', 'cores', 2], ['memoryMiB', 'memory', 2048], ['diskGiB', 'diskGiB', 8]] as const).map(([k, l, d]) => <Field key={k} label={t(`lxc.${l}`)}><input type="number" min={1} placeholder={String(d)} className={inputClass} value={lxc[k] ?? ''} onChange={(e) => setLxc(k, e.target.value)} /></Field>)}</div>
        </fieldset>
      )}
      {!!recipe.postDeploy?.length && <p className="text-xs text-hud-muted">{t('editor.postDeploy', { count: recipe.postDeploy.length })}</p>}
    </div>
  );
}
