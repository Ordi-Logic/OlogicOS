// Digest compact (≤ 3500 car.) des données résolues, destiné à la synthèse narrative IA. Aucun secret : uniquement des
// indicateurs, noms de lignes déjà présents dans le rapport et compteurs d'alertes.
const MAX = 3500;
const txt = (l, lang) => (l && typeof l === 'object' ? l[lang] ?? l.en ?? l.fr : String(l ?? ''));

export function buildDigest(snapshot, resolved, lang = 'fr') {
  const lines = [];
  const title = txt(snapshot.branding?.title, lang);
  lines.push(lang === 'en' ? `Report: ${title}` : `Rapport : ${title}`);
  for (const s of snapshot.sections) {
    const r = resolved[s.id];
    const head = txt(s.title, lang) || s.type;
    if (!r || r.status !== 'ok') { if (s.type !== 'executive-summary' && s.type !== 'text-notes') lines.push(`## ${head}: ${lang === 'en' ? 'unavailable' : 'indisponible'}`); continue; }
    if (s.type === 'kpi-grid') lines.push(`## ${head}: ${r.data.items.map((i) => `${txt(i.label, lang)}=${i.value ?? 'n/a'}${i.unit ?? ''}`).join('; ')}`);
    else if (s.type === 'module-table') {
      const bad = r.data.rows.filter((row) => ['failed', 'stale', 'down', 'stopped', 'critical', 'error'].includes(String(row.state ?? row.status ?? '').toLowerCase()));
      lines.push(`## ${head}: ${r.data.total} ${lang === 'en' ? 'rows' : 'lignes'}${bad.length ? `, ${bad.length} ${lang === 'en' ? 'abnormal' : 'anormales'} (${bad.slice(0, 5).map((x) => x.name ?? x.commonName ?? x.assetId ?? x.descr ?? '?').join(', ')})` : ''}`);
    } else if (s.type === 'chart-block') lines.push(`## ${head}: ${r.data.series.map((x) => `${x.label} min=${fmt(x.stats.min)} avg=${fmt(x.stats.avg)} max=${fmt(x.stats.max)}${x.unit}`).join('; ')}`);
    else if (s.type === 'alerts-digest') lines.push(`## ${head}: ${r.data.total} ${lang === 'en' ? 'alerts' : 'alertes'} (${r.data.groups.map((g) => `${g.moduleId}: ${g.counts.warning + g.counts.error + g.counts.critical}`).join(', ')})`);
  }
  return lines.join('\n').slice(0, MAX);
}
const fmt = (v) => (v === null || v === undefined ? 'n/a' : Math.round(v * 10) / 10);

export function aiQuestion(digest, lang = 'fr') {
  const intro = lang === 'en'
    ? 'Write a concise executive summary (max 150 words, Markdown, no heading) of the report data below: key points, anomalies, and 2-3 recommendations. Use ONLY these data; do not call tools.'
    : 'Rédige une synthèse exécutive concise (150 mots max, Markdown, sans titre) des données du rapport ci-dessous : points clés, anomalies et 2-3 recommandations. Utilise UNIQUEMENT ces données ; n\'appelle aucun outil.';
  return `${intro}\n\n${digest}`.slice(0, 4000);
}
