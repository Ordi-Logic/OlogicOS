import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

export const PLAIN = 'plain';
export const languageNames = languages.map((l) => l.name).sort((a, b) => a.localeCompare(b));

// Noms que @codemirror/language-data ne reconnaît pas seul, fréquents sur un serveur.
const BY_EXTENSION: Record<string, string> = {
  jsonc: 'JSON', json5: 'JSON', env: 'Shell', zsh: 'Shell', conf: 'Properties files', cfg: 'Properties files', cnf: 'Properties files',
  service: 'Properties files', timer: 'Properties files', socket: 'Properties files', mount: 'Properties files', repo: 'Properties files',
  svg: 'XML', plist: 'XML', xsd: 'XML', tf: 'Properties files', tfvars: 'Properties files',
};
const BY_NAME: Record<string, string> = {
  '.env': 'Shell', '.bashrc': 'Shell', '.zshrc': 'Shell', '.profile': 'Shell', containerfile: 'Dockerfile', '.npmrc': 'Properties files', '.editorconfig': 'Properties files',
};

export function detectLanguage(filename: string): string {
  const lower = filename.toLowerCase();
  const forced = BY_NAME[lower] ?? BY_EXTENSION[lower.slice(lower.lastIndexOf('.') + 1)];
  if (forced && languages.some((l) => l.name === forced)) return forced;
  return LanguageDescription.matchFilename(languages, filename)?.name ?? PLAIN;
}

/** Charge (à la demande) la coloration d'un langage ; `null` = texte brut. */
export async function loadLanguage(name: string) {
  const desc = languages.find((l) => l.name === name);
  return desc ? desc.load() : null;
}
