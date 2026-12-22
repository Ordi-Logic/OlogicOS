// Registres IEEE (MA-L 24 bits, MA-M 28 bits, MA-S 36 bits) : CSV « Registry,Assignment,Organization Name,Organization Address ».
// Fonctions pures, partagées par le script de génération (scripts-private/update-oui.mjs) et la mise à jour depuis l'interface.
export const REGISTRIES = {
  l: { bits: 24, hex: 6, url: 'https://standards-oui.ieee.org/oui/oui.csv' },
  m: { bits: 28, hex: 7, url: 'https://standards-oui.ieee.org/oui28/mam.csv' },
  s: { bits: 36, hex: 9, url: 'https://standards-oui.ieee.org/oui36/oui36.csv' },
};
const SKIP = /^(private|ieee registration authority)$/i;

/** Découpe une ligne CSV (champs entre guillemets, `""` = guillemet). */
function splitLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i += 1; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** → { prefixeHex minuscule : fabricant }. Lignes invalides, « Private » et blocs de l'autorité IEEE ignorés. */
export function parseIeeeCsv(text, kind) {
  const hex = REGISTRIES[kind]?.hex;
  const out = {};
  if (!hex) return out;
  const re = new RegExp(`^[0-9a-f]{${hex}}$`);
  for (const line of String(text ?? '').split(/\r?\n/).slice(1)) {
    if (!line) continue;
    const [, assignment, org] = splitLine(line);
    const key = String(assignment ?? '').trim().toLowerCase();
    const name = String(org ?? '').replace(/\s+/g, ' ').trim().slice(0, 64);
    if (re.test(key) && name && !SKIP.test(name)) out[key] = name;
  }
  return out;
}
