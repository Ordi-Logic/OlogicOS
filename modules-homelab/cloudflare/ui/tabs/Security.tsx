import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import { base, useResource } from '../useCloudflare';

interface Firewall { rulesets: { id: string; name: string; phase: string; rules: { id: string; action: string; description: string; expression: string; enabled: boolean }[] }[]; accessRules: { id: string; mode: string; target: string; value: string; notes: string }[] }
interface Entry { id: string; when: string; action: string; result: string; actor: string; resource: string; zone: string | null }

export default function Security({ instanceId, zone, hasAccount }: { instanceId: string; zone: string; hasAccount: boolean }) {
  const { t, i18n } = useTranslation('mod:cloudflare');
  const fw = useResource<Firewall>(`${base(instanceId)}/zones/${encodeURIComponent(zone)}/firewall`);
  const audit = useResource<{ entries: Entry[] }>(hasAccount ? `${base(instanceId)}/audit-log?limit=50` : null);
  return (
    <div className="flex flex-col gap-4" data-testid="cf-security">
      <HudPanel title={t('security.rules')}>
        {fw.data === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : fw.data === undefined ? <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p> : (
          <div className="flex flex-col gap-3 text-sm">
            {fw.data.rulesets.length === 0 && fw.data.accessRules.length === 0 && <p className="text-hud-muted">{t('security.empty')}</p>}
            {fw.data.rulesets.map((rs) => (
              <div key={rs.id}><p className="hud-label">{rs.name} · {rs.phase}</p>
                <ul>{rs.rules.map((r) => <li key={r.id} className={`border-t border-hud-border/50 py-1 ${r.enabled ? '' : 'text-hud-muted'}`}><span className="text-hud-primary">{r.action}</span> {r.description || r.expression}</li>)}</ul></div>))}
            {fw.data.accessRules.length > 0 && (
              <div><p className="hud-label">{t('security.access')}</p>
                <ul>{fw.data.accessRules.map((a) => <li key={a.id} className="border-t border-hud-border/50 py-1"><span className={a.mode === 'block' ? 'text-hud-danger' : 'text-hud-ok'}>{a.mode}</span> {a.target} {a.value} {a.notes && <span className="text-hud-muted">— {a.notes}</span>}</li>)}</ul></div>)}
          </div>)}
      </HudPanel>
      <HudPanel title={t('security.audit')}>
        {!hasAccount ? <p className="text-sm text-hud-muted">{t('needAccount')}</p> : audit.data === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : audit.data === undefined ? <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p> : (
          <ul className="text-sm" data-testid="cf-audit">
            {audit.data.entries.map((e) => (
              <li key={e.id} className="flex flex-wrap justify-between gap-2 border-t border-hud-border/50 py-1 first:border-0">
                <span><span className={e.result === 'success' ? 'text-hud-ok' : 'text-hud-danger'}>{e.action}</span> {e.resource}{e.zone ? ` · ${e.zone}` : ''}</span>
                <span className="text-xs text-hud-muted">{e.actor} · {new Date(e.when).toLocaleString(i18n.language)}</span>
              </li>))}
          </ul>)}
      </HudPanel>
    </div>
  );
}
