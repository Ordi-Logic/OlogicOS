// Appliqué avant le premier rendu pour éviter un flash de thème (fichier externe : la CSP interdit les scripts inline).
try {
  var t = JSON.parse(localStorage.getItem('ologicos.theme') || 'null');
  if (t) {
    document.documentElement.dataset.theme = t.theme;
    document.documentElement.dataset.base = t.base;
    if (t.accent) document.documentElement.style.setProperty('--custom-accent', t.accent);
  }
} catch (e) { /* stockage indisponible : thème par défaut */ }
