// Traductions « en » de tous les modules, réunies en un seul fichier chargé à la demande (voir `loadModuleLocales`).
const bundles: Record<string, object> = {
  ...import.meta.glob<object>('@modules/[!_]*/locales/en.json', { eager: true, import: 'default' }),
  ...import.meta.glob<object>('@modules-homelab/[!_]*/locales/en.json', { eager: true, import: 'default' }),
  ...import.meta.glob<object>('@modules-pro/[!_]*/locales/en.json', { eager: true, import: 'default' }),
  ...import.meta.glob<object>('@modules-enterprise/[!_]*/locales/en.json', { eager: true, import: 'default' }),
};

export default bundles;
