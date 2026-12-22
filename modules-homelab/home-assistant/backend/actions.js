// Validation stricte des appels de service Home Assistant : liste blanche domaine → service → paramètres.
// Toute valeur venant du navigateur ou d'un outil MCP passe ici avant d'atteindre Home Assistant.
import { isEntityId, domainOf } from './filter.js';

export const CATEGORIES = ['energy', 'climate', 'rack-power', 'security', 'quick-actions'];
const HVAC_MODES = new Set(['heat', 'cool', 'auto', 'off', 'heat_cool', 'dry', 'fan_only']);
const TOGGLE = ['turn_on', 'turn_off', 'toggle'];

/** domaine → service → validateur de `data` (retourne l'objet nettoyé ou lève invalid_input). */
const SERVICES = {
  switch: Object.fromEntries(TOGGLE.map((s) => [s, noData])),
  input_boolean: Object.fromEntries(TOGGLE.map((s) => [s, noData])),
  light: { turn_on: lightData, turn_off: noData, toggle: lightData },
  climate: { set_temperature: climateTemperature, set_hvac_mode: climateMode },
  cover: { open_cover: noData, close_cover: noData, stop_cover: noData },
  scene: { turn_on: noData },
  script: { turn_on: noData },
  automation: { turn_on: noData, turn_off: noData, toggle: noData, trigger: noData },
  update: { install: updateInstall, skip: noData, clear_skipped: noData },
};
/** Services système sans entité cible (domaine `homeassistant`). */
const SYSTEM_SERVICES = new Set(['restart', 'check_config']);
/** Domaines dont l'action agit sur le monde physique ou exécute du code : signalés dans l'audit et par les outils MCP. */
const SENSITIVE = new Set(['switch', 'cover', 'lock', 'script', 'input_boolean', 'automation', 'update', 'homeassistant']);

export const isSensitive = (domain) => SENSITIVE.has(domain);
export const allowedServices = () => Object.fromEntries(Object.entries(SERVICES).map(([d, s]) => [d, Object.keys(s)]));

const bad = (code = 'invalid_input') => { throw Object.assign(new Error(code), { code }); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : bad());
const finite = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : bad());

function noData(d) { if (Object.keys(d).length) bad(); return {}; }

const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+\-]{0,63}$/;
function updateInstall(d) {
  const out = {};
  for (const [k, v] of Object.entries(d)) {
    if (k === 'backup') out[k] = typeof v === 'boolean' ? v : bad();
    else if (k === 'version') out[k] = typeof v === 'string' && VERSION_RE.test(v) ? v : bad();
    else bad();
  }
  return out;
}

function lightData(d) {
  const out = {};
  for (const [k, v] of Object.entries(d)) {
    if (k === 'brightness_pct') out[k] = int(v, 0, 100);
    else if (k === 'color_temp_kelvin') out[k] = int(v, 1000, 10000);
    else if (k === 'rgb_color') out[k] = Array.isArray(v) && v.length === 3 ? v.map((c) => int(c, 0, 255)) : bad();
    else bad();
  }
  return out;
}

function climateTemperature(d) {
  const out = {};
  for (const [k, v] of Object.entries(d)) {
    if (['temperature', 'target_temp_high', 'target_temp_low'].includes(k)) out[k] = finite(v, -50, 100);
    else bad();
  }
  if (!('temperature' in out) && !('target_temp_high' in out && 'target_temp_low' in out)) bad();
  return out;
}

function climateMode(d) {
  const keys = Object.keys(d);
  if (keys.length !== 1 || keys[0] !== 'hvac_mode' || !HVAC_MODES.has(d.hvac_mode)) bad();
  return { hvac_mode: d.hvac_mode };
}

/**
 * Valide un appel { domain, service, entityId, data } et retourne sa forme canonique.
 * Règles : domaine+service en liste blanche ; entityId bien formé, du même domaine, présent dans le cache (`cache.get`) ;
 * `data` limité aux clés connues du service avec bornes numériques.
 */
export function validateCall({ domain, service, entityId, data } = {}, cache) {
  if (typeof domain !== 'string' || typeof service !== 'string') bad();
  const handler = Object.hasOwn(SERVICES, domain) && Object.hasOwn(SERVICES[domain], service) ? SERVICES[domain][service] : null;
  if (!handler) bad();
  if (!isEntityId(entityId) || domainOf(entityId) !== domain) bad();
  if (!cache?.get(entityId)) bad('NOT_FOUND');
  const raw = data === undefined || data === null ? {} : isObj(data) ? data : bad();
  return { domain, service, entityId, data: handler(raw) };
}

/** Service système sans entité (restart, check_config) : { service } → forme canonique. */
export function validateSystemCall({ service } = {}) {
  if (typeof service !== 'string' || !SYSTEM_SERVICES.has(service)) bad();
  return { domain: 'homeassistant', service, entityId: undefined, data: {} };
}

/** Épingle : { entityId, label (≤ 60, sans caractère de contrôle), category ∈ CATEGORIES }. */
export function validatePin({ entityId, label, category } = {}) {
  if (!isEntityId(entityId)) bad();
  const l = label === undefined || label === null ? '' : label;
  if (typeof l !== 'string' || l.length > 60 || /[\u0000-\u001f\u007f]/.test(l)) bad();
  if (!CATEGORIES.includes(category)) bad();
  return { entityId, label: l.trim(), category };
}

/** `hours` : entier 1..168 (défaut 24). */
export function validateHours(v, def = 24) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 168 ? n : bad();
}

export const CAMERA_RE = /^camera\.[a-z0-9_]{1,100}$/;
export const isCameraId = (v) => typeof v === 'string' && CAMERA_RE.test(v);
