import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import { errText, nameOf, useEntities, type Entity, type HA } from '../useHomeAssistant';
import EntityTile from '../components/EntityTile';

const match = (e: Entity, q: string) => !q || `${e.entityId} ${nameOf(e)}`.toLowerCase().includes(q.toLowerCase());

/** Grille de lancement en un clic des scènes et scripts (confirmation avant un script). */
export default function Scenes({ instanceId, ha, q }: { instanceId: string; ha: HA; q: string }) {
  const { t } = useTranslation('mod:home-assistant');
  const scenes = useEntities(instanceId, { domain: 'scene', limit: 200 }, ha.tick);
  const scripts = useEntities(instanceId, { domain: 'script', limit: 200 }, ha.tick);
  const [notice, setNotice] = useState<string | null>(null);
  const run = async (e: Entity, service: string) => {
    if (e.domain === 'script' && !window.confirm(t('actions.confirmScript', { name: nameOf(e) }))) return;
    setNotice(null);
    if (await ha.act(e, service)) setNotice(t('scenes.launched', { name: nameOf(e) }));
  };
  const section = (title: string, p: typeof scenes) => {
    const items = (p.page?.items ?? []).filter((e) => match(e, q));
    return (
      <HudPanel title={title}>
        {items.length === 0 ? <p className="text-sm text-hud-muted">{t('noResult')}</p> : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
            {items.map((e) => <EntityTile key={e.entityId} entity={e} canAct={ha.canAct} busy={ha.busy[e.entityId]} onAct={run} />)}
          </div>
        )}
      </HudPanel>
    );
  };
  const empty = scenes.page && scripts.page && scenes.page.total + scripts.page.total === 0;
  return (
    <div className="flex flex-col gap-4" data-testid="ha-scenes">
      {empty && <p className="text-sm text-hud-muted">{t('scenes.none')}</p>}
      {section(t('scenes.scenes'), scenes)}
      {section(t('scenes.scripts'), scripts)}
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {ha.actionError && <p role="alert" className="text-sm text-hud-danger">{errText(t, ha.actionError)}</p>}
    </div>
  );
}
