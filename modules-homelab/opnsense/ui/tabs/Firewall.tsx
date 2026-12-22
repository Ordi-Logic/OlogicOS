import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, errText, post, put, useAction, useLive } from '../useOpnsense';

interface Rule { uuid: string; enabled: boolean; action: string | null; interface: string | null; direction: string | null; protocol: string; ipprotocol: string; source: string; destination: string; sourceNet: string; sourcePort: string; destinationNet: string; destinationPort: string; description: string }
interface Alias { uuid: string; enabled: boolean; name: string; type: string; description: string; content: string[] }
interface RuleForm { uuid?: string; ipprotocol: string; enabled: boolean; action: string; interface: string; direction: string; protocol: string; source_net: string; source_port: string; destination_net: string; destination_port: string; description: string }
interface AliasForm { uuid?: string; enabled: boolean; name: string; type: string; description: string; content: string }

const emptyRule: RuleForm = { ipprotocol: 'inet', enabled: true, action: 'pass', interface: 'lan', direction: 'in', protocol: 'any', source_net: 'any', source_port: '', destination_net: 'any', destination_port: '', description: '' };
const emptyAlias: AliasForm = { enabled: true, name: '', type: 'host', description: '', content: '' };

export default function Firewall({ instanceId, canAct, pending, onChanged }: { instanceId: string; canAct: boolean; pending: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:opnsense');
  const [search, setSearch] = useState('');
  const rules = useLive<{ total: number; rows: Rule[] }>(instanceId, `/rules?limit=200${search ? `&search=${encodeURIComponent(search)}` : ''}`);
  const aliases = useLive<Alias[]>(instanceId, '/aliases');
  const act = useAction();
  const [ruleForm, setRuleForm] = useState<RuleForm | null>(null);
  const [aliasForm, setAliasForm] = useState<AliasForm | null>(null);
  const [dirty, setDirty] = useState(pending);
  const b = base(instanceId);

  const after = () => { setDirty(true); rules.reload(); aliases.reload(); onChanged(); };
  const toggle = (r: Rule) => void act.run(async () => { await post(`${b}/rules/${r.uuid}/toggle`, { enabled: !r.enabled }); after(); });
  const apply = () => void act.run(async () => { await post(`${b}/rules/apply`); await post(`${b}/aliases/apply`); setDirty(false); onChanged(); }, 'rules.applied');
  const saveRule = () => ruleForm && void act.run(async () => {
    const { uuid, ...body } = ruleForm;
    if (uuid) await put(`${b}/rules/${uuid}`, body); else await post(`${b}/rules`, body);
    setRuleForm(null); after();
  });
  const saveAlias = () => aliasForm && void act.run(async () => {
    const { uuid, content, ...rest } = aliasForm;
    const body = { ...rest, content: content.split('\n').map((x) => x.trim()).filter(Boolean) };
    if (uuid) await put(`${b}/aliases/${uuid}`, body); else await post(`${b}/aliases`, body);
    setAliasForm(null); after();
  });

  const fld = (label: string, el: React.ReactNode) => <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{label}</span>{el}</label>;
  const txt = (k: keyof RuleForm) => <input className={inputClass} value={String(ruleForm?.[k] ?? '')} onChange={(e) => setRuleForm((f) => f && { ...f, [k]: e.target.value })} />;
  const sel = (k: keyof RuleForm, opts: string[], tr?: (o: string) => string) => <select className={inputClass} value={String(ruleForm?.[k])} onChange={(e) => setRuleForm((f) => f && { ...f, [k]: e.target.value })}>{opts.map((o) => <option key={o} value={o}>{tr ? tr(o) : o}</option>)}</select>;

  return (
    <div className="flex flex-col gap-4">
      {act.error && <p role="alert" className="text-sm text-hud-danger">{t('actionError', { code: errText(t, act.error) })}</p>}
      {act.done && <p role="status" className="text-sm text-hud-ok">{t(act.done)}</p>}
      <HudPanel title={t('tabs.rules')} actions={
        <span className="flex items-center gap-2">
          {dirty && <span className="text-xs text-hud-warn">{t('rules.pending')}</span>}
          {canAct && <Button onClick={() => setRuleForm({ ...emptyRule })}>{t('rules.add')}</Button>}
          {canAct && <Button variant="primary" disabled={act.busy} onClick={apply}>{t('rules.apply')}</Button>}
        </span>}>
        <input className={`${inputClass} mb-3`} placeholder={t('rules.search')} aria-label={t('rules.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
        {rules.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, rules.error)}</p>}
        {rules.data && (rules.data.rows.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <div className="overflow-auto"><table className="w-full text-left text-sm">
            <thead><tr className="hud-label"><th className="py-1 font-normal">{t('rules.enabled')}</th><th className="font-normal">{t('rules.action')}</th><th className="font-normal">{t('rules.interface')}</th><th className="font-normal">{t('rules.protocol')}</th><th className="font-normal">{t('rules.source')}</th><th className="font-normal">{t('rules.destination')}</th><th className="font-normal">{t('rules.description')}</th><th /></tr></thead>
            <tbody>{rules.data.rows.map((r) => (
              <tr key={r.uuid} className={`border-t border-hud-border/50 ${r.enabled ? '' : 'text-hud-muted'}`}>
                <td className="py-1"><input type="checkbox" checked={r.enabled} disabled={!canAct || act.busy} aria-label={t('rules.toggle', { name: r.description || r.uuid.slice(0, 8) })} onChange={() => toggle(r)} /></td>
                <td className={r.action === 'pass' ? 'text-hud-ok' : 'text-hud-danger'}>{r.action ? t(`rules.${r.action}`, { defaultValue: r.action }) : '—'}</td>
                <td>{r.interface ?? '—'}</td><td>{r.protocol}</td><td className="text-xs">{r.source}</td><td className="text-xs">{r.destination}</td><td className="max-w-48 truncate">{r.description}</td>
                <td className="text-right">{canAct && <Button className="!px-2 !py-0.5 text-xs" onClick={() => setRuleForm({ uuid: r.uuid, enabled: r.enabled, action: r.action ?? 'pass', interface: r.interface ?? 'lan', direction: r.direction ?? 'in', protocol: r.protocol, ipprotocol: r.ipprotocol, source_net: r.sourceNet, source_port: r.sourcePort, destination_net: r.destinationNet, destination_port: r.destinationPort, description: r.description })}>{t('edit')}</Button>}</td>
              </tr>))}</tbody></table></div>))}
        {ruleForm && (
          <form className="mt-4 grid gap-3 rounded-md border border-hud-border p-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); saveRule(); }} aria-label={ruleForm.uuid ? t('rules.edit') : t('rules.add')}>
            {fld(t('rules.action'), sel('action', ['pass', 'block', 'reject'], (o) => t(`rules.${o}`)))}
            {fld(t('rules.interface'), txt('interface'))}
            {fld(t('rules.direction'), sel('direction', ['in', 'out'], (o) => t(`rules.${o}`)))}
            {fld(t('rules.protocol'), txt('protocol'))}
            {fld(t('rules.source'), txt('source_net'))}{fld(t('rules.sourcePort'), txt('source_port'))}
            {fld(t('rules.destination'), txt('destination_net'))}{fld(t('rules.destinationPort'), txt('destination_port'))}
            {fld(t('rules.description'), txt('description'))}
            <div className="col-span-full flex justify-end gap-2"><Button type="button" onClick={() => setRuleForm(null)}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={act.busy}>{t('save')}</Button></div>
          </form>)}
      </HudPanel>

      <HudPanel title={t('tabs.aliases')} actions={canAct && <Button onClick={() => setAliasForm({ ...emptyAlias })}>{t('alias.add')}</Button>}>
        {aliases.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, aliases.error)}</p>}
        {aliases.data && (aliases.data.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="hud-label"><th className="py-1 font-normal">{t('alias.name')}</th><th className="font-normal">{t('alias.type')}</th><th className="font-normal">{t('alias.content')}</th><th className="font-normal">{t('alias.description')}</th><th /></tr></thead>
            <tbody>{aliases.data.map((a) => (
              <tr key={a.uuid} className={`border-t border-hud-border/50 ${a.enabled ? '' : 'text-hud-muted'}`}>
                <td className="py-1">{a.name}</td><td>{t(`alias.types.${a.type}`, { defaultValue: a.type })}</td><td className="max-w-64 truncate text-xs">{a.content.join(', ')}</td><td>{a.description}</td>
                <td className="text-right">{canAct && <Button className="!px-2 !py-0.5 text-xs" onClick={() => setAliasForm({ uuid: a.uuid, enabled: a.enabled, name: a.name, type: a.type, description: a.description, content: a.content.join('\n') })}>{t('edit')}</Button>}</td>
              </tr>))}</tbody></table></div>))}
        {aliasForm && (
          <form className="mt-4 grid gap-3 rounded-md border border-hud-border p-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); saveAlias(); }} aria-label={aliasForm.uuid ? t('alias.edit') : t('alias.add')}>
            {fld(t('alias.name'), <input className={inputClass} value={aliasForm.name} onChange={(e) => setAliasForm({ ...aliasForm, name: e.target.value })} />)}
            {fld(t('alias.type'), <select className={inputClass} value={aliasForm.type} onChange={(e) => setAliasForm({ ...aliasForm, type: e.target.value })}>{['host', 'network', 'port', 'url'].map((o) => <option key={o} value={o}>{t(`alias.types.${o}`)}</option>)}</select>)}
            {fld(t('alias.content'), <textarea className={inputClass} rows={4} value={aliasForm.content} onChange={(e) => setAliasForm({ ...aliasForm, content: e.target.value })} />)}
            {fld(t('alias.description'), <input className={inputClass} value={aliasForm.description} onChange={(e) => setAliasForm({ ...aliasForm, description: e.target.value })} />)}
            <div className="col-span-full flex justify-end gap-2"><Button type="button" onClick={() => setAliasForm(null)}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={act.busy}>{t('save')}</Button></div>
          </form>)}
      </HudPanel>
    </div>
  );
}
