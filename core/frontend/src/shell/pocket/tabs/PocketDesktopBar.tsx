import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../../components/Icon';
import { Modal, inputClass } from '../../../components/ui';
import { MAX_DESKTOPS, useDesktop } from '../../../store/desktop';
import { createDesktop } from '../../../store/desktopSync';
import { DesktopMenu, SharedDesktops } from '../../dock/DesktopSwitcher';

const button = 'flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border border-hud-border px-3 text-sm text-hud-muted hover:border-hud-accent hover:text-hud-primary';

/** Bureau affiché sur cet appareil (mémorisé localement) : choix, création, gestion et bascule du mode « Organiser ». */
export function PocketDesktopBar({ editing, onToggleEditing }: { editing: boolean; onToggleEditing: () => void }) {
  const { t } = useTranslation();
  const desktops = useDesktop((s) => s.desktops);
  const activeId = useDesktop((s) => s.activeId);
  const switchTo = useDesktop((s) => s.switchTo);
  const [manage, setManage] = useState(false);
  const active = desktops.find((d) => d.id === activeId);
  if (!active) return null;

  const add = async () => {
    const id = await createDesktop(t('desktops.defaultName', { n: desktops.length + 1 }));
    if (id) setManage(true);
  };

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="pocket-desktop-bar">
      <select className={`${inputClass} min-h-11 min-w-0 flex-1 basis-full min-[440px]:basis-0`} aria-label={t('desktops.switcher')} value={active.id} onChange={(e) => switchTo({ id: e.target.value })}>
        {desktops.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
      {desktops.length < MAX_DESKTOPS && (
        <button type="button" className={button} aria-label={t('desktops.add')} title={t('desktops.add')} onClick={() => void add()}><Icon name="plus" size={16} /></button>
      )}
      <button type="button" className={button} aria-label={t('pocket.widgets.manage')} title={t('pocket.widgets.manage')} onClick={() => setManage(true)}><Icon name="sliders" size={16} /></button>
      <button type="button" className={`${button} ml-auto ${editing ? '!border-hud-accent bg-hud-accent/20 !text-hud-primary' : ''}`} aria-pressed={editing} onClick={onToggleEditing}>
        <Icon name={editing ? 'check' : 'edit'} size={16} />{t(editing ? 'pocket.widgets.done' : 'pocket.widgets.organize')}
      </button>
      {manage && (
        <Modal title={t('pocket.widgets.manage')} onClose={() => setManage(false)}>
          <DesktopMenu key={active.id} desktop={active} index={desktops.indexOf(active)} total={desktops.length} onClose={() => setManage(false)} />
          <SharedDesktops onClose={() => setManage(false)} />
        </Modal>
      )}
    </div>
  );
}
