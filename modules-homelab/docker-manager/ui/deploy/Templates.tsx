import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import { API, randomSecret, type DeployTemplate } from '../useDocker';
import type { ComposeState } from './ComposeForm';

/** Catalogue de modèles : « Utiliser » pré-remplit le Compose et le `.env` (secrets générés aléatoirement). */
export default function Templates({ onUse }: { onUse: (s: ComposeState, tpl: DeployTemplate) => void }) {
  const { t, i18n } = useTranslation('mod:docker-manager');
  const [list, setList] = useState<DeployTemplate[] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { let off = false; apiFetch<{ templates: DeployTemplate[] }>(`${API}/templates`).then((r) => { if (!off) setList(r.templates); }).catch(() => { if (!off) setErr(true); }); return () => { off = true; }; }, []);
  const lang = i18n.language?.startsWith('en') ? 'en' : 'fr';
  const use = (tpl: DeployTemplate) => onUse({
    stackName: tpl.id, yaml: tpl.composeYaml, secrets: tpl.variables.filter((v) => v.isSecret).map((v) => v.key),
    envText: tpl.variables.map((v) => `${v.key}=${v.isSecret && !v.default ? randomSecret() : v.default}`).join('\n'),
  }, tpl);
  if (err) return <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>;
  if (!list) return <p className="text-sm text-hud-muted">{t('loading')}</p>;
  return (
    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="dm-templates">
      {list.map((tpl) => (
        <li key={tpl.id} className="flex flex-col gap-2 rounded border border-hud-border bg-hud-surface p-3" data-testid={`dm-tpl-${tpl.id}`}>
          <h4 className="text-hud-primary">{tpl.name[lang]}</h4>
          <p className="flex-1 text-xs text-hud-muted">{tpl.description[lang]}</p>
          {tpl.requiresDockerSocket && <p className="text-xs text-hud-warn">{t('deploy.needsSocket')}</p>}
          <Button type="button" data-testid={`dm-tpl-use-${tpl.id}`} onClick={() => use(tpl)}>{t('deploy.useTemplate')}</Button>
        </li>))}
    </ul>
  );
}
