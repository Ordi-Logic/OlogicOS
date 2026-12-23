import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// « Définition de terminé » : un guide FR et EN pour chaque module, toutes éditions (sous-module absent = ignoré).
const repo = path.resolve(__dirname, '../../../..');
const modules = ['modules', 'modules-homelab', 'modules-pro', 'modules-enterprise'].flatMap((root) => {
  const dir = path.join(repo, root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, 'module.json')))
    .map((d) => [`${root}/${d.name}`, path.join(dir, d.name)] as const);
});
const headings = (md: string) => md.split('\n').filter((l) => /^#{1,3} /.test(l)).map((l) => l.split(' ')[0]);

describe.each(modules)('aide %s', (_name, dir) => {
  const read = (lang: string) => readFileSync(path.join(dir, 'help', `${lang}.md`), 'utf8');

  it('fr.md et en.md : présents, même structure, sans HTML', () => {
    const [fr, en] = [read('fr'), read('en')];
    expect(headings(fr).length).toBeGreaterThanOrEqual(5);
    expect(headings(en)).toEqual(headings(fr));
    // Hors code : `<hôte>` entre accents graves est du texte, pas du HTML.
    for (const md of [fr, en]) expect(md.replace(/```[\s\S]*?```|`[^`\n]*`/g, '')).not.toMatch(/<\/?[a-zA-Z][^>\n]*>/);
  });
});
