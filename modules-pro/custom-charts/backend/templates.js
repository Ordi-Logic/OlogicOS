// Modèles prêts à l'emploi : DONNÉES déclaratives (candidats moduleId + regex de chemin), résolues contre le catalogue réel.
// Aucun import cœur↔module ; un modèle sans aucune série résolue est marqué indisponible.
const S = (moduleId, re, o = {}) => ({ moduleId, re, ...o });

export const TEMPLATES = [
  {
    id: 'energy-thermal', cols: 2,
    charts: [
      { id: 'power-vs-temp', gridSpan: 2, height: 'tall', chartType: 'line', title: { fr: 'Puissance et températures', en: 'Power and temperatures' }, series: [
        { pick: [S('server-oob', /^watts$/)], label: { fr: 'Puissance', en: 'Power' }, unit: 'W', yAxisId: 'left', color: 'series-1' },
        { pick: [S('server-oob', /^inlet$/), S('truenas', /^maxTempC$/)], label: { fr: 'Température entrée', en: 'Inlet temperature' }, unit: '°C', yAxisId: 'right', color: 'series-3' },
        { pick: [S('server-oob', /^exhaust$/)], label: { fr: 'Température sortie', en: 'Exhaust temperature' }, unit: '°C', yAxisId: 'right', color: 'series-5' },
      ] },
      { id: 'power-area', gridSpan: 1, height: 'normal', chartType: 'area', title: { fr: 'Énergie', en: 'Energy' }, series: [
        { pick: [S('server-oob', /^watts$/)], label: { fr: 'Puissance', en: 'Power' }, unit: 'W', color: 'series-2' },
      ] },
      { id: 'cpu-temp-gauge', gridSpan: 1, height: 'normal', chartType: 'gauge', title: { fr: 'Température CPU max', en: 'Max CPU temperature' }, series: [
        { pick: [S('server-oob', /^maxCpu$/)], label: { fr: 'CPU', en: 'CPU' }, unit: '°C', color: 'series-5', aggregation: 'last' },
      ] },
    ],
  },
  {
    id: 'bandwidth', cols: 2,
    charts: [
      { id: 'wan', gridSpan: 2, height: 'normal', chartType: 'area', title: { fr: 'Bande passante WAN', en: 'WAN bandwidth' }, series: [
        { pick: [S('opnsense', /^rxBps$/)], label: { fr: 'Réception', en: 'Download' }, unit: 'Mbps', multiplier: 0.000008, color: 'series-1' },
        { pick: [S('opnsense', /^txBps$/)], label: { fr: 'Émission', en: 'Upload' }, unit: 'Mbps', multiplier: 0.000008, color: 'series-2' },
      ] },
      { id: 'media', gridSpan: 2, height: 'normal', chartType: 'line', title: { fr: 'Flux médias', en: 'Media streams' }, series: [
        { pick: [S('jellyfin', /^mbps$/)], label: { fr: 'Jellyfin', en: 'Jellyfin' }, unit: 'Mbps', color: 'series-4' },
        { pick: [S('plex', /^mbps$/)], label: { fr: 'Plex', en: 'Plex' }, unit: 'Mbps', color: 'series-3' },
      ] },
    ],
  },
  {
    id: 'compute-health', cols: 2,
    charts: [
      { id: 'hosts-cpu', gridSpan: 2, height: 'normal', chartType: 'line', title: { fr: 'Charge CPU', en: 'CPU load' }, series: [
        { pick: [S('proxmox-ve', /^nodes\[[^\]]+\]\.cpu$/)], label: { fr: 'Proxmox', en: 'Proxmox' }, unit: '%', color: 'series-1' },
        { pick: [S('linux-host-monitor', /^cpu$/)], label: { fr: 'Hôte Linux', en: 'Linux host' }, unit: '%', color: 'series-2' },
        { pick: [S('truenas', /^load1$/)], label: { fr: 'TrueNAS (load1)', en: 'TrueNAS (load1)' }, unit: '', yAxisId: 'right', color: 'series-4' },
      ] },
      { id: 'hosts-mem', gridSpan: 2, height: 'normal', chartType: 'area', title: { fr: 'Mémoire', en: 'Memory' }, series: [
        { pick: [S('proxmox-ve', /^nodes\[[^\]]+\]\.memPct$/)], label: { fr: 'Proxmox', en: 'Proxmox' }, unit: '%', color: 'series-3' },
        { pick: [S('linux-host-monitor', /^mem$/)], label: { fr: 'Hôte Linux', en: 'Linux host' }, unit: '%', color: 'series-5' },
      ] },
    ],
  },
];

/** Résout un modèle contre le catalogue : → { id, available, board, missing }. `lang` choisit nom de série par défaut. */
export function resolveTemplate(tpl, catalog, canRead = () => true) {
  let missing = 0;
  const charts = [];
  for (const ch of tpl.charts) {
    const series = [];
    for (const sp of ch.series) {
      let found = null;
      for (const cand of sp.pick) {
        if (!canRead(cand.moduleId)) continue;
        const mod = catalog.modules.find((m) => m.moduleId === cand.moduleId);
        for (const inst of mod?.instances ?? []) {
          const metric = inst.metrics.find((x) => cand.re.test(x.path));
          if (metric) { found = { moduleId: cand.moduleId, instanceId: inst.id, metricPath: metric.path, collection: metric.collection }; break; }
        }
        if (found) break;
      }
      if (!found) { missing++; continue; }
      series.push({
        label: sp.label.fr, moduleId: found.moduleId, instanceId: found.instanceId, metricPath: found.metricPath, collection: found.collection,
        aggregation: sp.aggregation ?? 'avg', color: sp.color ?? 'series-1', yAxisId: sp.yAxisId ?? 'left', unit: sp.unit ?? '', multiplier: sp.multiplier ?? 1, offset: 0,
      });
    }
    if (series.length) charts.push({ id: ch.id, title: ch.title, gridSpan: ch.gridSpan ?? 1, height: ch.height ?? 'normal', chartType: ch.chartType, series });
  }
  return { id: tpl.id, available: charts.length > 0, missing, board: { cols: tpl.cols ?? 2, charts, probes: [] } };
}
