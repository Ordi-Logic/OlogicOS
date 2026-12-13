import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// « Définition de terminé » : i18n FR + EN complets pour chaque module du dépôt.
const root = path.resolve(__dirname, '../../../../modules');
const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
const base = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, ''); // formes plurielles : une seule clé logique

describe.each(readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name))('module %s', (id) => {
  const dir = path.join(root, id);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'module.json'), 'utf8'));
  const fr = JSON.parse(readFileSync(path.join(dir, 'locales/fr.json'), 'utf8'));
  const en = JSON.parse(readFileSync(path.join(dir, 'locales/en.json'), 'utf8'));
  const set = (o: object) => [...new Set(keys(o).map(base))].sort();

  it('FR et EN ont les mêmes clés', () => expect(set(fr)).toEqual(set(en)));

  it('les clés i18n du manifeste existent dans les deux langues', () => {
    const wanted = [manifest.name, manifest.description, ...manifest.instanceConfig.schema.map((f: { label?: string }) => f.label)].filter(Boolean) as string[];
    for (const k of wanted) for (const [lang, loc] of [['fr', fr], ['en', en]] as const) expect(set(loc), `${lang}:${k}`).toContain(k);
  });

  it('aucune couleur hexadécimale en dur dans l\'UI', () => {
    const ui = path.join(dir, 'ui');
    if (!existsSync(ui)) return;
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of files(ui)) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
