import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { useDesktop, MAX_DESKTOPS } from '../../store/desktop';
import { createDesktop, deleteDesktop, duplicateDesktop, reorderDesktops } from '../../store/desktopSync';
import { apiFetch } from '../../auth/session';
import { useQuery } from '@tanstack/react-query';
import { VisibilityPicker } from '../../components/VisibilityPicker';
import { useWindows } from '../../store/windows';
import { DESKTOP_ACCENTS, DESKTOP_ICONS, type Desktop } from '../../types';
import { Popover } from '../Popover';
import { useDesktopAlertLevels } from '../widgets/useDesktopAlerts';

const pill = 'relative flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs transition';

/** Sélecteur de bureaux virtuels : pilules (nom, fenêtres, alerte) + création ; menu d'édition sur le bureau actif. */
export function DesktopSwitcher() {
  const { t } = useTranslation();
  const desktops = useDesktop((s) => s.desktops);
  const activeId = useDesktop((s) => s.activeId);
  const switchTo = useDesktop((s) => s.switchTo);
  const windows = useWindows((s) => s.windows);
  const levels = useDesktopAlertLevels();
  const [menu, setMenu] = useState(false);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const w of windows) if (!w.sticky && w.desktopId) m.set(w.desktopId, (m.get(w.desktopId) ?? 0) + 1);
    return m;
  }, [windows]);
  const stickyCount = windows.filter((w) => w.sticky).length;

  const active = desktops.find((d) => d.id === activeId);
  if (!desktops.length) return null;

  const add = async () => {
    const id = await createDesktop(t('desktops.defaultName', { n: desktops.length + 1 }));
    if (id) setMenu(true);
  };

  return (
    <div className="relative flex min-w-0 items-center gap-1.5" data-testid="desktop-switcher">
      <div role="tablist" aria-label={t('desktops.switcher')} className="hud-scroll-x flex min-w-0 items-center gap-1.5 overflow-x-auto px-0.5 py-0.5">
        {desktops.map((d, i) => {
          const selected = d.id === activeId;
          const level = selected ? undefined : levels.get(d.id);
          const n = (counts.get(d.id) ?? 0) + stickyCount;
          const alertLabel = level ? t(level === 'error' ? 'desktops.alertCritical' : 'desktops.alertWarning') : '';
          return (
            <div key={d.id} className="relative shrink-0">
              <button
                role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} data-testid={`desktop-tab-${i}`} data-alert={level ?? 'none'}
                title={[d.name, t('desktops.shortcut', { n: i + 1 }), alertLabel].filter(Boolean).join(' — ')}
                aria-label={[d.name, alertLabel].filter(Boolean).join(' — ')}
                onClick={() => (selected ? setMenu((v) => !v) : (setMenu(false), switchTo({ id: d.id })))}
                className={`${pill} ${selected ? 'border-hud-accent bg-hud-accent/20 text-hud-primary shadow-hud-glow' : 'border-hud-border text-hud-muted hover:border-hud-accent hover:text-hud-primary'}
                  ${level === 'error' ? '!border-hud-danger !text-hud-danger' : level === 'warning' ? '!border-hud-warn !text-hud-warn' : ''}`}
              >
                <Icon name={d.icon} size={14} />
                <span className={`max-w-28 truncate ${selected ? '' : 'hidden lg:inline'}`}>{d.name}</span>
                {n > 0 && <span className="rounded-full bg-hud-accent/25 px-1.5 text-[10px] tabular-nums text-hud-primary" data-testid={`desktop-count-${i}`}>{n}</span>}
                {level && (
                  <span aria-hidden="true" data-testid={`desktop-alert-${i}`} className={`hud-pulse absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full ${level === 'error' ? 'bg-hud-danger' : 'bg-hud-warn'}`} />
                )}
              </button>
            </div>
          );
        })}
      </div>
      {/* Hors de la zone défilante (overflow) pour ne pas être rognée. */}
      {active && (
        <Popover open={menu} onClose={() => setMenu(false)} align="left" className="w-64">
          <DesktopMenu key={active.id} desktop={active} index={desktops.indexOf(active)} total={desktops.length} onClose={() => setMenu(false)} />
          <SharedDesktops onClose={() => setMenu(false)} />
        </Popover>
      )}
      {desktops.length < MAX_DESKTOPS && (
        <button className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-dashed border-hud-border text-hud-muted transition hover:border-hud-accent hover:text-hud-primary"
          aria-label={t('desktops.add')} title={t('desktops.add')} data-testid="desktop-add" onClick={() => void add()}>
          <Icon name="plus" size={14} />
        </button>
      )}
    </div>
  );
}

export function DesktopMenu({ desktop, index, total, onClose }: { desktop: Desktop; index: number; total: number; onClose: () => void }) {
  const { t } = useTranslation();
  const patch = useDesktop((s) => s.patchDesktop);
  const desktops = useDesktop((s) => s.desktops);
  const [name, setName] = useState(desktop.name);
  const [confirm, setConfirm] = useState(false);
  const commit = () => { const v = name.trim(); if (v && v !== desktop.name) patch(desktop.id, { name: v.slice(0, 40) }); else setName(desktop.name); };
  const swap = (to: number) => {
    const ids = desktops.map((d) => d.id);
    [ids[index], ids[to]] = [ids[to]!, ids[index]!];
    void reorderDesktops(ids);
  };
  const tile = (on: boolean) => `grid h-7 w-7 place-items-center rounded-md border transition ${on ? 'border-hud-accent bg-hud-accent/25 text-hud-primary' : 'border-transparent text-hud-muted hover:bg-hud-accent/15'}`;

  return (
    <div className="space-y-2" data-testid="desktop-menu">
      <label className="block">
        <span className="hud-label">{t('desktops.rename')}</span>
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') { commit(); (e.target as HTMLInputElement).blur(); } }}
          className="mt-1 w-full rounded-md border border-hud-border bg-hud-surface px-2 py-1 text-sm text-hud-text" data-testid="desktop-name" />
      </label>
      <VisibilityPicker value={desktop.visibility ?? 'private'} onChange={(v) => patch(desktop.id, { visibility: v })} hintKey="desktops.visibilityHint" />
      <div>
        <p className="hud-label">{t('desktops.icon')}</p>
        <div className="mt-1 flex flex-wrap gap-1" role="radiogroup" aria-label={t('desktops.icon')}>
          {DESKTOP_ICONS.map((ic) => (
            <button key={ic} role="radio" aria-checked={desktop.icon === ic} aria-label={ic} className={tile(desktop.icon === ic)} onClick={() => patch(desktop.id, { icon: ic })}><Icon name={ic} size={14} /></button>
          ))}
        </div>
      </div>
      <div>
        <p className="hud-label">{t('desktops.accent')}</p>
        <div className="mt-1 flex gap-1" role="radiogroup" aria-label={t('desktops.accent')}>
          <button role="radio" aria-checked={!desktop.accentThemeOverride} className={`${tile(!desktop.accentThemeOverride)} px-2 !w-auto text-xs`} onClick={() => patch(desktop.id, { accentThemeOverride: null })}>{t('desktops.accents.theme')}</button>
          {DESKTOP_ACCENTS.map((a) => (
            // Pastille colorée par le token d'accent du bureau (data-accent), jamais par une couleur codée en dur.
            <button key={a} role="radio" aria-checked={desktop.accentThemeOverride === a} aria-label={t(`desktops.accents.${a}`)} title={t(`desktops.accents.${a}`)} data-testid={`accent-${a}`}
              className={tile(desktop.accentThemeOverride === a)} onClick={() => patch(desktop.id, { accentThemeOverride: a })}>
              <span data-accent={a} className="h-3.5 w-3.5 rounded-full bg-hud-accent" />
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between border-t border-hud-border/60 pt-2">
        <div className="flex gap-1">
          <button className={`${tile(false)} disabled:opacity-30`} disabled={index === 0} aria-label={t('desktops.moveLeft')} title={t('desktops.moveLeft')} onClick={() => swap(index - 1)}><Icon name="chevronLeft" size={14} /></button>
          <button className={`${tile(false)} disabled:opacity-30`} disabled={index === total - 1} aria-label={t('desktops.moveRight')} title={t('desktops.moveRight')} onClick={() => swap(index + 1)}><Icon name="chevronRight" size={14} /></button>
        </div>
        {total > 1 && (confirm ? (
          <span className="flex items-center gap-1 text-xs">
            <button className="rounded-md bg-hud-danger/25 px-2 py-1 text-hud-danger hover:bg-hud-danger/40" data-testid="desktop-delete-confirm" onClick={() => { onClose(); void deleteDesktop(desktop.id); }}>{t('desktops.deleteConfirm')}</button>
            <button className="rounded-md px-2 py-1 text-hud-muted hover:bg-hud-accent/15" onClick={() => setConfirm(false)}>{t('common.cancel')}</button>
          </span>
        ) : (
          <button className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-hud-danger hover:bg-hud-danger/20" data-testid="desktop-delete" onClick={() => setConfirm(true)}><Icon name="trash" size={13} />{t('desktops.delete')}</button>
        ))}
      </div>
      {total > 1 && confirm && <p className="text-xs text-hud-muted">{t('desktops.deleteHint')}</p>}
    </div>
  );
}

interface SharedDesktop extends Desktop { ownerEmail: string | null }

/** Bureaux partagés par les autres utilisateurs : lecture seule, avec « Dupliquer » vers ses propres bureaux. */
export function SharedDesktops({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { data } = useQuery({ queryKey: ['desktops', 'shared'], queryFn: () => apiFetch<SharedDesktop[]>('/api/desktops/shared'), staleTime: 30_000 });
  if (!data?.length) return null;
  return (
    <div className="mt-3 border-t border-hud-border pt-2" data-testid="shared-desktops">
      <p className="hud-label">{t('desktops.shared')}</p>
      <ul className="mt-1 space-y-1">
        {data.map((d) => (
          <li key={d.id} className="flex items-center gap-2 text-xs">
            <Icon name={d.icon} size={13} />
            <span className="min-w-0 flex-1 truncate" title={d.ownerEmail ?? undefined}>{d.name}{d.ownerEmail ? ` — ${d.ownerEmail}` : ''}</span>
            <button className="rounded-md px-2 py-0.5 text-hud-muted hover:bg-hud-accent/15 hover:text-hud-primary" onClick={() => { void duplicateDesktop(d.id).then(onClose); }}>{t('desktops.duplicate')}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
