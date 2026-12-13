import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import type { Capabilities, Model, PortGroup } from '../useNetworkDevices';

const TYPES = ['switch', 'l3-switch', 'router'] as const;
const FAMILIES = ['cisco-ios', 'cisco-sxb-cli', 'omada-cli', 'snmp-generic'] as const;
const ROLES = ['access', 'uplink', 'wan-routed', 'combo'] as const;
const MEDIA = ['rj45', 'sfp', 'sfp+', 'combo'] as const;
const CAP_KEYS: (keyof Capabilities)[] = ['supportsSshCli', 'supportsTelnet', 'supportsSnmp', 'supportsPoe', 'supportsVlanConfig', 'supportsSaveConfig', 'supportsRoutingTable', 'supportsTunnels', 'supportsNat'];
const ACTIONS = ['shutdown', 'noShutdown', 'setVlan', 'poeOff', 'poeAuto', 'save', 'runningConfig'] as const;
const OID_KEYS = ['cpuCisco', 'memUsed', 'memFree', 'temp', 'poeBudget', 'poeUsed', 'poePort'] as const;

export const emptyModel = (): Model => ({
  modelId: '', builtin: false, vendor: '', modelName: '', deviceType: 'switch', osFamily: 'cisco-ios',
  capabilities: { supportsSshCli: true, supportsTelnet: true, supportsSnmp: true, supportsPoe: false, poeBudgetWatts: 0, supportsVlanConfig: true, supportsSaveConfig: true, supportsRoutingTable: false, supportsTunnels: false, supportsNat: false },
  layout: { groups: [] }, snmp: { oids: {} }, commands: {},
});
const newGroup = (n: number): PortGroup => ({ id: `grp${n}`, label: '', role: 'access', media: 'rj45', ports: { prefix: 'Gi1/0/', from: 1, to: 24, poe: false } });

/** Formulaire de profil matériel : identité, capacités, topologie des ports, surcharges de templates CLI, OID SNMP. */
export default function ModelEditor({ value, readOnly, busy, error, details, onSave, onCancel }: {
  value: Model; readOnly: boolean; busy: boolean; error: string; details?: string[]; onSave: (m: Model) => void; onCancel: () => void;
}) {
  const { t } = useTranslation('mod:network-devices');
  const [m, setM] = useState<Model>(structuredClone(value));
  const isNew = !value.modelId;
  const set = (p: Partial<Model>) => setM((c) => ({ ...c, ...p }));
  const setCap = (k: keyof Capabilities, v: boolean | number) => setM((c) => ({ ...c, capabilities: { ...c.capabilities, [k]: v } }));
  const setGroup = (i: number, p: Partial<PortGroup>) => setM((c) => ({ ...c, layout: { groups: c.layout.groups.map((g, j) => (j === i ? { ...g, ...p } : g)) } }));
  const setPorts = (i: number, p: Partial<PortGroup['ports']>) => setM((c) => ({ ...c, layout: { groups: c.layout.groups.map((g, j) => (j === i ? { ...g, ports: { ...g.ports, ...p } } : g)) } }));
  const lab = (k: string, child: React.ReactNode) => <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(k)}</span>{child}</label>;
  const dis = readOnly;
  const numIn = (v: number | undefined, on: (n: number) => void, label: string) => <input aria-label={label} className={`${inputClass} !w-20`} type="number" disabled={dis} value={v ?? ''} onChange={(e) => on(Number(e.target.value))} />;

  return (
    <form data-testid="nd-model-editor" className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (!dis) onSave(m); }}>
      {dis && <p className="text-sm text-hud-muted" data-testid="nd-model-builtin">{t('models.builtinNote')}</p>}
      <fieldset className="grid gap-3 md:grid-cols-2" disabled={dis}>
        <legend className="hud-label mb-1">{t('models.identity')}</legend>
        {lab('models.modelId', <input className={inputClass} data-testid="nd-model-id" disabled={dis || !isNew} value={m.modelId} onChange={(e) => set({ modelId: e.target.value.trim() })} />)}
        {lab('models.vendor', <input className={inputClass} value={m.vendor} onChange={(e) => set({ vendor: e.target.value })} />)}
        {lab('models.modelName', <input className={inputClass} data-testid="nd-model-name" value={m.modelName} onChange={(e) => set({ modelName: e.target.value })} />)}
        {lab('models.deviceType', <select className={inputClass} value={m.deviceType} onChange={(e) => set({ deviceType: e.target.value as Model['deviceType'] })}>{TYPES.map((x) => <option key={x} value={x}>{t(`deviceType.${x}`)}</option>)}</select>)}
        {lab('models.osFamily', <select className={inputClass} value={m.osFamily} onChange={(e) => set({ osFamily: e.target.value as Model['osFamily'] })}>{FAMILIES.map((x) => <option key={x} value={x}>{t(`osFamily.${x}`)}</option>)}</select>)}
      </fieldset>

      <fieldset className="flex flex-col gap-2" disabled={dis}>
        <legend className="hud-label mb-1">{t('models.capabilities')}</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {CAP_KEYS.map((k) => <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!m.capabilities[k]} onChange={(e) => setCap(k, e.target.checked)} />{t(`caps.${k}`)}</label>)}
        </div>
        {m.capabilities.supportsPoe && lab('models.poeBudget', numIn(m.capabilities.poeBudgetWatts, (n) => setCap('poeBudgetWatts', n), t('models.poeBudget')))}
      </fieldset>

      <fieldset className="flex flex-col gap-2" disabled={dis}>
        <legend className="hud-label mb-1">{t('models.layout')}</legend>
        {m.layout.groups.map((g, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2 rounded border border-hud-border/60 p-2" data-testid="nd-group-row">
            <input aria-label={t('models.groupId')} className={`${inputClass} !w-24`} placeholder={t('models.groupId')} value={g.id} onChange={(e) => setGroup(i, { id: e.target.value })} />
            <input aria-label={t('models.groupLabel')} className={`${inputClass} !w-32`} placeholder={t('models.groupLabel')} value={g.label} onChange={(e) => setGroup(i, { label: e.target.value })} />
            <select aria-label={t('models.role')} className={`${inputClass} !w-auto`} value={g.role} onChange={(e) => setGroup(i, { role: e.target.value as PortGroup['role'] })}>{ROLES.map((x) => <option key={x} value={x}>{t(`role.${x}`)}</option>)}</select>
            <select aria-label={t('models.media')} className={`${inputClass} !w-auto`} value={g.media} onChange={(e) => setGroup(i, { media: e.target.value as PortGroup['media'] })}>{MEDIA.map((x) => <option key={x} value={x}>{x}</option>)}</select>
            <input aria-label={t('models.prefix')} className={`${inputClass} !w-28`} placeholder={t('models.prefix')} value={g.ports.prefix ?? ''} onChange={(e) => setPorts(i, { prefix: e.target.value })} />
            {numIn(g.ports.from, (n) => setPorts(i, { from: n }), t('models.from'))}{numIn(g.ports.to, (n) => setPorts(i, { to: n }), t('models.to'))}
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" disabled={!m.capabilities.supportsPoe} checked={g.ports.poe} onChange={(e) => setPorts(i, { poe: e.target.checked })} />PoE</label>
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={g.rows === 2} onChange={(e) => setGroup(i, { rows: e.target.checked ? 2 : 1 })} />{t('models.twoRows')}</label>
            <Button type="button" onClick={() => setM((c) => ({ ...c, layout: { groups: c.layout.groups.filter((_, j) => j !== i) } }))}>{t('models.removeGroup')}</Button>
          </div>))}
        <div><Button type="button" data-testid="nd-add-group" onClick={() => setM((c) => ({ ...c, layout: { groups: [...c.layout.groups, newGroup(c.layout.groups.length + 1)] } }))}>{t('models.addGroup')}</Button></div>
      </fieldset>

      <fieldset className="flex flex-col gap-2" disabled={dis}>
        <legend className="hud-label mb-1">{t('models.commands')}</legend>
        <p className="text-xs text-hud-muted">{t('models.commandsHelp')}</p>
        <div className="grid gap-2 md:grid-cols-2">
          {ACTIONS.map((a) => lab(`models.cmd.${a}`, <input className={inputClass} placeholder={t('models.defaultDriver')} value={m.commands[a] ?? ''} onChange={(e) => setM((c) => { const cm = { ...c.commands }; if (e.target.value) cm[a] = e.target.value; else delete cm[a]; return { ...c, commands: cm }; })} />))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-2" disabled={dis}>
        <legend className="hud-label mb-1">{t('models.oids')}</legend>
        <div className="grid gap-2 md:grid-cols-2">
          {OID_KEYS.map((k) => lab(`models.oid.${k}`, <input className={inputClass} placeholder={t('models.defaultOid')} value={m.snmp.oids[k] ?? ''} onChange={(e) => setM((c) => { const o = { ...c.snmp.oids }; if (e.target.value) o[k] = e.target.value; else delete o[k]; return { ...c, snmp: { oids: o } }; })} />))}
        </div>
      </fieldset>

      {error && <p role="alert" className="text-sm text-hud-danger" data-testid="nd-model-error">{error}{details?.length ? ` (${details.join(', ')})` : ''}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>{t('cancel')}</Button>
        {!dis && <Button type="submit" variant="primary" data-testid="nd-model-save" disabled={busy || !m.modelId || !m.modelName || !m.vendor}>{t('save')}</Button>}
      </div>
    </form>
  );
}
