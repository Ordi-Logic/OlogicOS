// Schémas de validation partagés : widgets épinglés (bureau) et bureaux virtuels.
export const MAX_DESKTOPS = 8;
export const MAX_WIDGETS_PER_DESKTOP = 60;
/** Icônes proposées pour un bureau (sous-ensemble de `components/Icon.tsx` du frontend). */
export const DESKTOP_ICONS = ['grid', 'monitor', 'server', 'activity', 'cpu', 'shield', 'layers', 'globe', 'radar', 'box', 'database', 'home', 'wifi', 'bell', 'key'];
/** Nuances HUD : jamais de couleur libre, le frontend les traduit en variables CSS du thème. */
export const DESKTOP_ACCENTS = ['cyan', 'amber', 'emerald', 'violet', 'rose'];

export const widgetSchema = {
  type: 'object', required: ['id', 'moduleId', 'mode', 'x', 'y', 'w', 'h'], additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 40 },
    moduleId: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,31}$' },
    mode: { enum: ['single', 'aggregate'] },
    variant: { type: 'string', pattern: '^[a-z0-9-]{1,40}$' }, // modèle de widget déclaré par le module
    instanceId: { type: 'string', maxLength: 40 },
    displayMode: { enum: ['auto', 'stacked', 'carousel', 'single'] },
    targetInstanceId: { type: 'string', maxLength: 40 },
    carouselAutoPlay: { type: 'boolean' },
    carouselIntervalSec: { type: 'integer', minimum: 3, maximum: 300 },
    includedInstanceIds: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 40 } },
    focusOnAlert: { type: 'boolean' },
    columns: { type: 'integer', minimum: 1, maximum: 4 },
    mobileOrder: { type: 'integer', minimum: 0, maximum: 1000 }, // vue mobile : rang dans la colonne
    mobileHeight: { enum: ['s', 'm', 'l'] },
    x: { type: 'integer', minimum: 0, maximum: 100 }, y: { type: 'integer', minimum: 0, maximum: 4000 }, g: { type: 'integer', minimum: 1, maximum: 10 },
    w: { type: 'integer', minimum: 1, maximum: 24 }, h: { type: 'integer', minimum: 1, maximum: 100 },
  },
};

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 40 } } };
const name = { type: 'string', minLength: 1, maxLength: 40, pattern: '\\S' };
const icon = { enum: DESKTOP_ICONS };
const visibility = { enum: ['private', 'shared'] };
// `null` = retour à l'accent du thème.
const accent = { anyOf: [{ enum: DESKTOP_ACCENTS }, { type: 'null' }] };

export const desktopSchemas = {
  idParam,
  create: { type: 'object', additionalProperties: false, properties: { name, icon, accentThemeOverride: accent, visibility } },
  update: {
    type: 'object', additionalProperties: false, required: ['rev'], minProperties: 2,
    properties: {
      rev: { type: 'integer', minimum: 0 }, name, icon, accentThemeOverride: accent, visibility,
      widgets: { type: 'array', maxItems: MAX_WIDGETS_PER_DESKTOP, items: widgetSchema },
    },
  },
  order: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', minItems: 1, maxItems: MAX_DESKTOPS, items: { type: 'string', maxLength: 40 } } } },
};
