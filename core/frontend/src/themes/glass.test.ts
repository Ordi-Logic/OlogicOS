import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('le verre des fenêtres déclare la propriété préfixée AVANT `backdrop-filter` (sinon Lightning CSS supprime la standard)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/themes/themes.css'), 'utf8');
  expect(css).toMatch(/\.hud-glass-strong \{[^}]*-webkit-backdrop-filter:[^;]+; backdrop-filter:[^;]+;/);
});
