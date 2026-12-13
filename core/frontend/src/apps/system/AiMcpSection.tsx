import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../auth/session';
import { useInstances } from '../../sdk/data';
import { useWindows } from '../../store/windows';
import { Button } from '../../components/ui';
import { tm } from '../../i18n';
import { Notice, Section, errText, useSaveSettings, useSettings } from './shared';

interface ToolGroup { moduleId: string; status: string; tools: { name: string; description: string; readOnly: boolean; destructive: boolean }[] }

export default function AiMcpSection() {
  const { t } = useTranslation();
  const { data: settings } = useSettings();
  const save = useSaveSettings();
  const { data: groups = [], isLoading } = useQuery({ queryKey: ['system-mcp-tools'], queryFn: () => apiFetch<ToolGroup[]>('/api/system/mcp-tools') });
  const { data: instances = [] } = useInstances();
  const open = useWindows((s) => s.open);
  const copilot = instances.filter((i) => i.moduleId === 'ologicos-copilot');
  const confirm = settings?.settings.ai.confirmDestructiveTools ?? true;

  return (
    <div>
      <Section title={t('system.ai.copilot')} hint={t('system.ai.copilotHint')}>
        {copilot.length === 0 ? <p className="text-sm text-hud-muted">{t('system.ai.noCopilot')}</p> : (
          <ul className="text-sm">{copilot.map((i) => <li key={i.id} className="flex items-center justify-between border-t border-hud-border/60 py-1.5"><span>{i.name}</span><span className={`text-xs ${i.status === 'ok' ? 'text-hud-ok' : 'text-hud-warn'}`}>{t(`status.${i.status}`, { defaultValue: i.status })}</span></li>)}</ul>
        )}
        <div><Button onClick={() => open({ appId: 'instances', w: 900, h: 540 })}>{t('system.ai.openInstances')}</Button></div>
      </Section>

      <Section title={t('system.ai.policy')} hint={t('system.ai.policyHint')}>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={confirm} disabled={!settings || save.isPending} onChange={(e) => save.mutate({ ai: { confirmDestructiveTools: e.target.checked } })} className="accent-[var(--hud-accent)]" />
          {t('system.ai.confirmDestructive')}
        </label>
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
      </Section>

      <Section title={t('system.ai.tools')} hint={t('system.ai.toolsHint')}>
        {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p> : groups.map((g) => (
          <details key={g.moduleId} className="rounded-md border border-hud-border/60 px-2 py-1">
            <summary className="cursor-pointer text-sm">{g.moduleId === 'core' ? t('system.ai.coreTools') : tm(g.moduleId, 'module.name', g.moduleId)} <span className="text-xs text-hud-muted">({g.tools.length})</span></summary>
            <ul className="mt-1 text-xs">
              {g.tools.map((tool) => (
                <li key={tool.name} className="flex items-center justify-between gap-2 border-t border-hud-border/40 py-1">
                  <span className="font-mono">{tool.name}</span>
                  <span className={tool.destructive ? 'text-hud-danger' : tool.readOnly ? 'text-hud-ok' : 'text-hud-warn'}>{tool.destructive ? t('system.ai.destructive') : tool.readOnly ? t('system.ai.readOnly') : t('system.ai.write')}</span>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </Section>
    </div>
  );
}
