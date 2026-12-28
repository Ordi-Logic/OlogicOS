import { VisibilityBadge, VisibilityPicker } from '../components/VisibilityPicker';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, setRunOnDraft, useAuth } from '../auth/session';
import { useInstances, useModules } from '../sdk/data';
import { useInstanceCreator, takePendingCreator, useInstanceEditor, takePendingEditor, type InstancePrefill } from '../sdk/instanceCreator';
import { useOpenWorkspace } from '../sdk/workspace';
import { getModuleUi } from '../registry';
import { tm } from '../i18n';
import { SchemaForm, type InstanceDraft } from '../components/SchemaForm';
import { Button, IconButton, Modal, StatusDot } from '../components/ui';
import { AlertPoliciesPanel } from '../components/AlertPoliciesPanel';
import { ExposurePanel } from '../components/ExposurePanel';
import { CredentialSourcePicker } from '../components/credentials/CredentialSourcePicker';
import { CredentialSlotsContext, useVaultBindings } from '../components/credentials/useVaultBindings';
import { Icon } from '../components/Icon';
import { RunOnPicker, runOnError } from '../components/RunOnPicker';
import { PlacementPicker, placementModes } from '../components/PlacementPicker';
import { useAppDeployer } from '../sdk/appDeployer';
import { useSatellites } from './system/satellitesApi';
import { InstanceHealthDialog } from './InstanceHealthDialog';
import type { Instance, ModuleInfo, Placement } from '../types';

/** Sous cette largeur de fenêtre, la liste des modules prend toute la place au lieu de partager l'écran. */
const NARROW_W = 640;
const SIDE_KEY = 'instances.side.open';

/** Barre latérale repliable : préférence mémorisée en large ; en étroit, ouverte seulement s'il reste un module à choisir. */
function useSidebar(hasSelection: boolean) {
  const [el, ref] = useState<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [wideOpen, setWideOpen] = useState(() => localStorage.getItem(SIDE_KEY) !== '0');
  const [narrowOpen, setNarrowOpen] = useState(!hasSelection);
  useEffect(() => {
    if (!el) return;
    // Largeur 0 = fenêtre masquée ou non mesurée : on garde le mode courant.
    const measure = () => { if (el.clientWidth > 0) setNarrow(el.clientWidth < NARROW_W); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  const open = narrow ? narrowOpen : wideOpen;
  const toggle = () => {
    if (narrow) setNarrowOpen(!narrowOpen);
    else { localStorage.setItem(SIDE_KEY, wideOpen ? '0' : '1'); setWideOpen(!wideOpen); }
  };
  return { ref, narrow, open, toggle, closeIfNarrow: () => setNarrowOpen(false) };
}

type Dialog = { kind: 'form'; instance: Instance | null } | { kind: 'delete' | 'credentials'; instance: Instance } | null;

/** Opérateur (Blind-Use) : ne change que la liaison au coffre d'une instance existante. */
function BindCredentialsForm({ instance, onDone, onCancel }: { instance: Instance; onDone: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const vault = useVaultBindings(instance);
  const save = useMutation({
    mutationFn: () => apiFetch(`/api/instances/${instance.id}/vault-bindings`, { method: 'PUT', json: vault.payload() }),
    onSuccess: onDone,
  });
  const changes = vault.payload().vaultBindings;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-hud-muted">{t('vault.picker.operatorHint')}</p>
      <CredentialSourcePicker vault={vault} bindOnly />
      {save.error && <p role="alert" className="text-xs text-hud-danger">{(save.error as Error).message}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={save.isPending || !changes || Object.values(changes).some((v) => !v)} onClick={() => save.mutate()}>{t('common.save')}</Button>
      </div>
    </div>
  );
}

export default function InstancesApp({ initialModuleId }: { initialModuleId?: string } = {}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const canWrite = useAuth((s) => s.user?.role === 'admin');
  const canBind = useAuth((s) => s.user?.role === 'operator');
  const canCreate = canWrite || canBind; // un opérateur crée ses propres instances ; il ne gère que celles dont il est propriétaire
  const [visibility, setVisibility] = useState<'private' | 'shared'>('shared'); // défaut à la création : partagé
  const { data: allModules = [], isLoading } = useModules();
  // Modules masqués par l'admin : absents de la liste, sauf celui pour lequel la fenêtre a été ouverte.
  const modules = useMemo(() => allModules.filter((m) => !m.hidden || m.id === initialModuleId), [allModules, initialModuleId]);
  const { data: instances = [] } = useInstances();
  const [selected, setSelected] = useState<string | undefined>(initialModuleId);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [healthId, setHealthId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false); // vue « toutes les instances » (tous modules)
  const [cat, setCat] = useState('all');
  const [openCats, setOpenCats] = useState<Set<string>>(new Set()); // catégories dépliées (réduites par défaut)
  const [query, setQuery] = useState('');
  const [formTab, setFormTab] = useState<'config' | 'alerts'>('config');
  const [runOn, setRunOn] = useState<string | null>(null); // satellite choisi à la création
  const { data: satData } = useSatellites(canWrite);
  const satName = (id?: string | null) => (id ? satData?.items?.find((s) => s.id === id)?.name ?? null : null);

  // Aucun module présélectionné, sauf ouverture ciblée depuis un autre module : on déplie alors sa catégorie.
  useEffect(() => {
    const m = initialModuleId ? modules.find((x) => x.id === initialModuleId) : undefined;
    if (m) setOpenCats((prev) => new Set(prev).add(m.manifest?.category ?? 'other'));
  }, [modules, initialModuleId]);
  const mod = modules.find((m) => m.id === selected);
  const side = useSidebar(!!initialModuleId);
  const openWorkspace = useOpenWorkspace();
  const shownIds = new Set(modules.filter((m) => {
    const q = query.trim().toLowerCase();
    return (cat === 'all' || (m.manifest?.category ?? 'other') === cat) && (!q || `${tm(m.id, m.manifest?.name, m.id)} ${m.id}`.toLowerCase().includes(q));
  }).map((m) => m.id));
  const list = showAll
    ? instances.filter((i) => shownIds.has(i.moduleId)).sort((a, b) => a.name.localeCompare(b.name, i18n.language))
    : instances.filter((i) => i.moduleId === selected);
  const ui = selected ? getModuleUi(selected) : undefined;
  const refresh = () => qc.invalidateQueries({ queryKey: ['instances'] });
  const modName = (m: ModuleInfo) => tm(m.id, m.manifest?.name, m.id);
  const catOf = (m: ModuleInfo) => m.manifest?.category ?? 'other';
  const catLabel = (c: string) => t(`launcher.categories.${c}`, { defaultValue: c });
  const categories = useMemo(() => [...new Set(modules.map(catOf))].sort(), [modules]);
  const shownModules = modules.filter((m) => {
    const q = query.trim().toLowerCase();
    return (cat === 'all' || catOf(m) === cat) && (!q || `${modName(m)} ${m.id}`.toLowerCase().includes(q));
  });
  // Groupé par catégorie (triée par libellé), modules triés alphabétiquement ; recherche/filtre = tout déplier.
  const forceOpen = query.trim() !== '' || cat !== 'all';
  const groups = useMemo(() => {
    const by = new Map<string, ModuleInfo[]>();
    for (const m of shownModules) by.set(catOf(m), [...(by.get(catOf(m)) ?? []), m]);
    const cmp = (a: string, b: string) => a.localeCompare(b, i18n.language, { sensitivity: 'base' });
    return [...by.entries()]
      .map(([c, mods]) => [c, [...mods].sort((a, b) => cmp(modName(a), modName(b)))] as [string, ModuleInfo[]])
      .sort((a, b) => cmp(catLabel(a[0]), catLabel(b[0])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownModules, i18n.language]);

  const save = useMutation({
    mutationFn: ({ draft, instance }: { draft: InstanceDraft; instance: Instance | null }) =>
      instance
        ? apiFetch<Instance>(`/api/instances/${instance.id}`, { method: 'PATCH', json: draft })
        : apiFetch<Instance>('/api/instances', { method: 'POST', json: { moduleId: selected, ...draft, visibility, ...(runOn ? { satelliteId: runOn } : {}) } }),
    onSuccess: () => { void refresh(); setDialog(null); },
  });
  const remove = useMutation({
    mutationFn: (i: Instance) => apiFetch(`/api/instances/${i.id}`, { method: 'DELETE' }),
    onSuccess: () => { void refresh(); setDialog(null); },
  });
  // Changement de site d'exécution d'une instance existante : appliqué tout de suite (fonctionne aussi avec un formulaire de module personnalisé).
  const move = useMutation({
    mutationFn: ({ id, satelliteId, placement }: { id: string; satelliteId?: string | null; placement?: Placement }) => apiFetch<Instance>(`/api/instances/${id}`, { method: 'PATCH', json: placement ? { placement } : { satelliteId } }),
    onSuccess: () => void refresh(),
  });
  // Partage d'une instance existante : appliqué tout de suite (propriétaire ou admin).
  const share = useMutation({
    mutationFn: ({ id, visibility: v }: { id: string; visibility: 'private' | 'shared' }) => apiFetch<Instance>(`/api/instances/${id}`, { method: 'PATCH', json: { visibility: v } }),
    onSuccess: () => void refresh(),
  });
  const toggle = useMutation({
    mutationFn: (i: Instance) => apiFetch(`/api/instances/${i.id}`, { method: 'PATCH', json: { enabled: !i.enabled } }),
    onSuccess: () => void refresh(),
  });

  // Demande de création pré-remplie (SDK `useOpenInstanceCreator`) : consommée une seule fois, admin uniquement.
  const pendingCreator = useInstanceCreator((s) => s.pending);
  const [defaults, setDefaults] = useState<InstancePrefill | undefined>(undefined);
  useEffect(() => {
    if (!pendingCreator || (initialModuleId && initialModuleId !== pendingCreator.moduleId)) return;
    const p = takePendingCreator(pendingCreator.moduleId);
    if (!p || !canWrite) return;
    setSelected(p.moduleId); setDefaults(p.prefill); setFormTab('config'); setDialog({ kind: 'form', instance: null });
  }, [pendingCreator, initialModuleId, canWrite]);

  const deployer = useAppDeployer();

  // Demande d'édition d'une instance (icône d'engrenage de `InstancePicker`) : ouvre directement sa modale de configuration.
  const pendingEditor = useInstanceEditor((s) => s.pending);
  useEffect(() => {
    if (!pendingEditor || (initialModuleId && initialModuleId !== pendingEditor.moduleId) || !canWrite) return;
    const target = instances.find((x) => x.id === pendingEditor.instanceId && x.moduleId === pendingEditor.moduleId);
    if (!target) return;
    takePendingEditor(pendingEditor.moduleId);
    setSelected(target.moduleId); setDefaults(undefined); setFormTab('config'); setDialog({ kind: 'form', instance: target });
  }, [pendingEditor, initialModuleId, canWrite, instances]);

  // Nouvelle instance : le site choisi accompagne la création et « Tester la connexion » des formulaires propres aux modules.
  const creating = dialog?.kind === 'form' && !dialog.instance;
  useEffect(() => { setRunOnDraft(creating ? runOn : null); return () => setRunOnDraft(null); }, [creating, runOn]);
  const closeDialog = () => { setFormTab('config'); setDialog(null); setDefaults(undefined); save.reset(); remove.reset(); move.reset(); setRunOn(null); };
  const customSettings = mod?.manifest?.instanceConfig.autoGenerateFromSchema === false && ui?.Settings;
  const Settings = ui?.Settings;
  const alertDefs = mod?.manifest?.alertDefinitions ?? [];
  const slots = mod?.manifest?.instanceConfig.credentialSlots ?? [];

  const sideToggle = <IconButton icon="list" label={t(side.open ? 'instances.hideSidebar' : 'instances.showSidebar')} onClick={side.toggle} aria-expanded={side.open} data-testid="instances-sidebar-toggle" />;

  if (isLoading) return <p className="p-4 text-sm text-hud-muted">{t('common.loading')}</p>;
  if (!modules.length) return <p className="p-6 text-sm text-hud-muted">{t('instances.noModules')}</p>;

  return (
    <div ref={side.ref} className="flex h-full min-h-0">
      {side.open && <nav aria-label={t('instances.modules')} className={`overflow-auto p-2 ${side.narrow ? 'min-w-0 flex-1' : 'w-72 shrink-0 border-r border-hud-border'}`}>
        <div className="flex items-center justify-between gap-2 px-2 py-1">
          <p className="hud-label">{t('instances.modules')}</p>
          {side.narrow && sideToggle}
        </div>
        <div className="mb-2 flex flex-col gap-1.5">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('instances.search')} aria-label={t('instances.search')}
            className="w-full rounded-md border border-hud-border bg-transparent px-2 py-1 text-sm outline-none placeholder:text-hud-muted focus:border-hud-accent" />
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label={t('instances.category')}
            className="w-full rounded-md border border-hud-border bg-hud-surface px-2 py-1 text-sm outline-none focus:border-hud-accent">
            <option value="all">{t('instances.allCategories')}</option>
            {categories.map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}
          </select>
        </div>
        <button type="button" aria-current={showAll} onClick={() => { setShowAll(true); side.closeIfNarrow(); }} data-testid="all-instances"
          className={`mb-1 flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition ${showAll ? 'border-hud-accent bg-hud-accent/15' : 'border-transparent hover:bg-hud-accent/10'}`}>
          <span className="min-w-0 flex-1">{t('instances.all')}</span>
          <span className="text-xs text-hud-muted">{instances.length}</span>
        </button>
        {shownModules.length === 0 && <p className="px-2 py-1 text-xs text-hud-muted">{t('instances.noMatch')}</p>}
        <div className="flex flex-col gap-1">
          {groups.map(([c, mods]) => {
            const isOpen = forceOpen || openCats.has(c);
            const count = mods.reduce((acc, m) => acc + instances.filter((i) => i.moduleId === m.id).length, 0);
            return (
              <section key={c} data-testid={`cat-${c}`}>
                <button type="button" aria-expanded={isOpen} onClick={() => setOpenCats((prev) => { const n = new Set(prev); if (n.has(c)) n.delete(c); else n.add(c); return n; })}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs font-semibold uppercase tracking-wide text-hud-muted hover:bg-hud-accent/10">
                  <span aria-hidden className="w-3">{isOpen ? '▾' : '▸'}</span>
                  <span className="min-w-0 flex-1 truncate">{catLabel(c)}</span>
                  <span className="font-normal">{count}</span>
                </button>
                {isOpen && (
                  <ul className="mt-0.5 flex flex-col gap-1 pl-2">
                    {mods.map((m) => {
                      const n = instances.filter((i) => i.moduleId === m.id).length;
                      return (
                        <li key={m.id}>
                          <button
                            aria-current={!showAll && m.id === selected} onClick={() => { setShowAll(false); setSelected(m.id); side.closeIfNarrow(); }}
                            className={`flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition ${!showAll && m.id === selected ? 'border-hud-accent bg-hud-accent/15' : 'border-transparent hover:bg-hud-accent/10'}`}
                          >
                            <Icon name={m.manifest?.icon} size={16} className="text-hud-primary" />
                            <span className="min-w-0 flex-1 break-words" title={modName(m)}>{modName(m)}</span>
                            {m.status !== 'loaded' ? <Icon name="alert" size={14} className="text-hud-danger" /> : <span className="text-xs text-hud-muted">{n}</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      </nav>}

      {!(side.narrow && side.open) && <section className={`flex min-w-0 flex-1 flex-col ${side.narrow ? 'p-2' : 'p-4'}`}>
        <div className="mb-2">{sideToggle}</div>
        {!showAll && !mod ? <p className="text-sm text-hud-muted">{t('instances.selectModule')}</p> : (
          <>
            {showAll ? (
              <header className="mb-3"><h3 className="text-base font-semibold">{t('instances.all')} <span className="text-xs font-normal text-hud-muted">{list.length}</span></h3></header>
            ) : mod && (
            <header className="mb-3 flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-base font-semibold">{modName(mod)} <span className="text-xs font-normal text-hud-muted">v{mod.version ?? '?'}</span></h3>
                {mod.manifest?.description && <p className="truncate text-xs text-hud-muted">{tm(mod.id, mod.manifest.description)}</p>}
              </div>
              {canCreate && mod.status === 'loaded' && mod.manifest?.deploy && deployer && <Button onClick={() => deployer.open(mod.id)}><Icon name="plus" size={15} />{t('instances.deploy')}</Button>}
              {canCreate && mod.status === 'loaded' && <Button variant="primary" onClick={() => { setDefaults(undefined); setVisibility('shared'); setDialog({ kind: 'form', instance: null }); }}><Icon name="plus" size={15} />{t('instances.add')}</Button>}
            </header>
            )}

            {mod && !showAll && mod.status !== 'loaded' && <p role="alert" className="mb-3 rounded-md border border-hud-danger/60 bg-hud-danger/10 p-2 text-xs text-hud-danger">{t('instances.moduleError', { error: mod.error ?? '' })}</p>}
            {mod && !showAll && !ui && mod.status === 'loaded' && <p className="mb-3 rounded-md border border-hud-warn/60 bg-hud-warn/10 p-2 text-xs text-hud-warn">{t('instances.uiUnavailable')}</p>}
            {!canCreate && <p className="mb-2 text-xs text-hud-muted">{t('instances.adminOnly')}</p>}

            {list.length === 0 ? <p className="text-sm text-hud-muted">{t(showAll ? 'instances.emptyAll' : 'instances.empty')}</p> : (
              <div className="min-h-0 overflow-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="hud-label text-left">
                      <th className="py-1.5 pr-2 font-normal">{t('instances.name')}</th>
                      {showAll && <th className="px-2 font-normal">{t('instances.type')}</th>}
                      <th className="px-2 font-normal">{t('visibility.label')}</th>
                      <th className="px-2 font-normal">{t('instances.status')}</th>
                      <th className="px-2 font-normal">{t('instances.enabled')}</th>
                      <th className="px-2 font-normal">{t('instances.lastSeen')}</th>
                      <th className="pl-2 text-right font-normal">{t('instances.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((i) => (
                      <tr key={i.id} className="border-t border-hud-border/60">
                        <td className="py-2 pr-2 font-medium">
                          <div className="break-words">{mod?.status === 'loaded' ? <button type="button" className="text-left text-hud-primary hover:underline" title={t('instances.openModule')} onClick={() => openWorkspace(i.moduleId, { instanceId: i.id })}>{i.name}</button> : i.name}</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                          {i.placement && i.placement.mode !== 'single' && <span className="rounded border border-hud-accent px-1.5 py-0.5 text-[11px] font-normal text-hud-primary" title={t('instances.placement.label')}>{t('instances.placement.badge', { mode: t(`instances.placement.modes.${i.placement.mode}`), count: i.placement.nodes.length })}</span>}
                          {i.satelliteId && (!i.placement || i.placement.mode === 'single') && <span className="rounded border border-hud-border px-1.5 py-0.5 text-[11px] font-normal text-hud-muted" title={t('instances.runOn.label')}>{t('instances.runOn.badge', { name: satName(i.satelliteId) ?? '…' })}</span>}
                          </div>
                        </td>
                        {showAll && <td className="px-2 text-xs">{(() => { const m = modules.find((x) => x.id === i.moduleId); return m ? modName(m) : i.moduleId; })()}</td>}
                        <td className="px-2"><VisibilityBadge value={i.visibility} /></td>
                        <td className="px-2">
                          <button type="button" className="rounded px-1 hover:bg-hud-accent/10" title={t('instances.health.open', { name: i.name })} aria-label={`${t('instances.health.open', { name: i.name })} — ${t(`status.${i.status}`)}`} onClick={() => setHealthId(i.id)}><StatusDot status={i.status} /></button>
                        </td>
                        <td className="px-2">
                          <input type="checkbox" role="switch" aria-label={`${t('instances.enabled')} — ${i.name}`} checked={i.enabled} disabled={!(i.canManage ?? canWrite) || toggle.isPending}
                            onChange={() => toggle.mutate(i)} className="accent-[var(--hud-accent)]" />
                        </td>
                        <td className="px-2 text-xs text-hud-muted">{i.lastSeenAt ? new Date(i.lastSeenAt).toLocaleString(i18n.language) : t('common.never')}</td>
                        <td className="pl-2 text-right">
                          {(i.canManage ?? canWrite) && (
                            <div className="inline-flex gap-1">
                              <IconButton icon={i.visibility === 'private' ? 'lock' : 'globe'} label={t(i.visibility === 'private' ? 'visibility.makeShared' : 'visibility.makePrivate', { name: i.name })} disabled={share.isPending}
                                onClick={() => share.mutate({ id: i.id, visibility: i.visibility === 'private' ? 'shared' : 'private' })} />
                              <IconButton icon="edit" label={`${t('common.edit')} ${i.name}`} onClick={() => { setSelected(i.moduleId); setDefaults(undefined); setDialog({ kind: 'form', instance: i }); }} />
                              <IconButton icon="trash" label={`${t('common.delete')} ${i.name}`} onClick={() => setDialog({ kind: 'delete', instance: i })} className="hover:!text-hud-danger" />
                            </div>
                          )}
                          {canBind && (showAll ? (modules.find((x) => x.id === i.moduleId)?.manifest?.instanceConfig.credentialSlots?.length ?? 0) > 0 : slots.length > 0) && <IconButton icon="lock" label={`${t('vault.picker.operatorAction')} ${i.name}`} onClick={() => { setSelected(i.moduleId); setDialog({ kind: 'credentials', instance: i }); }} />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>}

      {instances.filter((i) => i.id === healthId).map((i) => <InstanceHealthDialog key={i.id} instance={i} canRetry={canCreate} onClose={() => setHealthId(null)} />)}

      {dialog?.kind === 'form' && mod?.manifest && (
        <Modal wide onClose={closeDialog} title={dialog.instance ? t('instances.editTitle', { name: dialog.instance.name }) : t('instances.addTitle', { module: modName(mod) })}>
          {alertDefs.length > 0 && (
            <div role="tablist" aria-label={t('alerts.title')} className="mb-3 flex gap-1 border-b border-hud-border">
              {(['config', 'alerts'] as const).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={formTab === k} onClick={() => setFormTab(k)}
                  className={`px-3 py-1.5 text-sm ${formTab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`alerts.tab.${k}`)}</button>
              ))}
            </div>
          )}
          {alertDefs.length > 0 && formTab === 'alerts' && (
            dialog.instance
              ? <AlertPoliciesPanel instanceId={dialog.instance.id} definitions={alertDefs} canWrite={canWrite} />
              : <p className="text-sm text-hud-muted">{t('alerts.saveFirst')}</p>
          )}
          {/* Toujours monté (masqué) : basculer d'onglet ne perd pas la saisie en cours. */}
          <div hidden={alertDefs.length > 0 && formTab === 'alerts'}>
            {canWrite && dialog.instance && placementModes(mod.manifest).length > 0 && (() => {
              const live = instances.find((x) => x.id === dialog.instance!.id) ?? dialog.instance!;
              return <PlacementPicker manifest={mod.manifest} instance={live} disabled={move.isPending} onApply={(placement) => move.mutate({ id: live.id, placement })} error={move.error ? runOnError(t, move.error) : null} />;
            })()}
            {canWrite && !(dialog.instance && placementModes(mod.manifest).length > 0) && (
              <RunOnPicker manifest={mod.manifest} disabled={move.isPending}
                value={dialog.instance ? (instances.find((x) => x.id === dialog.instance!.id)?.satelliteId ?? null) : runOn}
                onChange={(id) => (dialog.instance ? move.mutate({ id: dialog.instance.id, satelliteId: id }) : setRunOn(id))}
                error={move.error ? runOnError(t, move.error) : save.error instanceof ApiError && runOn ? runOnError(t, save.error) : null} />
            )}
            {dialog.instance && mod.manifest.exposes?.length ? <ExposurePanel moduleId={mod.id} instanceId={dialog.instance.id} canWrite={canWrite} /> : null}
            {canCreate && (!dialog.instance || (dialog.instance.canManage ?? canWrite)) && (
              <div className="mb-3">
                <VisibilityPicker value={dialog.instance ? (instances.find((x) => x.id === dialog.instance!.id)?.visibility ?? 'shared') : visibility} disabled={share.isPending}
                  onChange={(v) => (dialog.instance ? share.mutate({ id: dialog.instance.id, visibility: v }) : setVisibility(v))} />
              </div>
            )}
            <CredentialSlotsContext.Provider value={canCreate ? slots : []}>
            {customSettings && Settings ? (
              <Suspense fallback={<p className="text-sm text-hud-muted">{t('common.loading')}</p>}>
                <Settings moduleId={mod.id} instance={dialog.instance} defaults={dialog.instance ? undefined : defaults} onClose={() => { void refresh(); closeDialog(); }} />
              </Suspense>
            ) : (
              <SchemaForm
                moduleId={mod.id} manifest={mod.manifest} instance={dialog.instance} defaults={dialog.instance ? undefined : defaults} submitting={save.isPending}
                serverError={save.error instanceof ApiError ? save.error : save.error ? new ApiError(0, t('common.error')) : null}
                onSubmit={(draft) => save.mutate({ draft, instance: dialog.instance })} onCancel={closeDialog}
              />
            )}
            </CredentialSlotsContext.Provider>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'credentials' && (
        <Modal wide onClose={closeDialog} title={t('vault.picker.operatorTitle', { name: dialog.instance.name })}>
          <CredentialSlotsContext.Provider value={slots}>
            <BindCredentialsForm instance={dialog.instance} onCancel={closeDialog} onDone={() => { void refresh(); closeDialog(); }} />
          </CredentialSlotsContext.Provider>
        </Modal>
      )}

      {dialog?.kind === 'delete' && (
        <Modal onClose={closeDialog} title={t('instances.deleteTitle')}>
          <p className="text-sm">{t('instances.deleteConfirm', { name: dialog.instance.name })}</p>
          {remove.error && <p role="alert" className="mt-2 text-xs text-hud-danger">{(remove.error as Error).message}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={closeDialog}>{t('common.cancel')}</Button>
            <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(dialog.instance)}>{t('common.delete')}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
