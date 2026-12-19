import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon, inputClass } from '@ologicos/sdk';
import { api, type WorkflowSummary } from '../api';

/**
 * Choix du workflow de raisonnement de la conversation (administrateur/opérateur). Vide = défaut de l'instance.
 * Seuls les workflows publiés sont proposés ; le serveur revérifie à l'envoi et ne change jamais les droits de l'utilisateur.
 */
export function WorkflowPicker({ value, onChange, disabled }: { value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const [list, setList] = useState<WorkflowSummary[]>([]);
  useEffect(() => { void api.workflows().then((r) => setList(r.workflows.filter((w) => w.published))).catch(() => {}); }, []);
  // Aucun workflow personnalisé : le sélecteur n'apporterait rien (l'intégré est le défaut).
  if (!list.some((w) => !w.builtin) && !value) return null;
  return (
    <label className="flex items-center gap-1 text-xs text-hud-muted" title={t('workflow.chat.help')}>
      <Icon name="layers" size={13} />
      <select className={`${inputClass} !w-auto !py-0.5`} aria-label={t('workflow.chat.label')} data-testid="chat-workflow" disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('workflow.chat.inherit')}</option>
        {list.map((w) => <option key={w.id} value={w.id}>{w.builtin ? t('workflow.builtinName') : w.name}</option>)}
        {value && !list.some((w) => w.id === value) && <option value={value}>{value}</option>}
      </select>
    </label>
  );
}
