// Composition de l'extension navigateur, partagée par `scripts/build-extension.mjs` et le téléchargement depuis OlogicOS.
export const FILES = ['background.js', 'capture.js', 'lib.js', 'options.html', 'options.js', 'page.js', 'popup.html', 'popup.js', 'style.css', '_locales', 'icons'];
export const TARGETS = ['chrome', 'firefox'];

export function manifestFor(target, base, version) {
  const manifest = { ...base, version };
  if (target === 'firefox') {
    manifest.background = { scripts: ['background.js'], type: 'module' };
    manifest.browser_specific_settings = { gecko: { id: 'vault@ologicos.app', strict_min_version: '128.0' } };
  }
  return manifest;
}

export const manifestJson = (target, base, version) => `${JSON.stringify(manifestFor(target, base, version), null, 2)}\n`;
