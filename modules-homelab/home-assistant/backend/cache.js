import { domainOf, isEntityId } from './filter.js';

// Seuls ces attributs sont conservés en mémoire (empreinte réduite, aucune donnée volumineuse ni sensible).
const KEEP_ATTRS = [
  'friendly_name', 'unit_of_measurement', 'device_class', 'state_class', 'icon',
  'brightness', 'color_mode', 'rgb_color', 'color_temp_kelvin',
  'temperature', 'current_temperature', 'target_temp_high', 'target_temp_low', 'hvac_mode', 'hvac_modes', 'hvac_action', 'min_temp', 'max_temp', 'target_temp_step',
  'current_position', 'supported_features',
  'installed_version', 'latest_version', 'release_url', 'release_summary', 'title', 'in_progress', 'update_percentage', 'skipped_version', 'last_triggered', 'mode', 'current',
];

export function reduceAttributes(attrs = {}) {
  const out = {};
  for (const k of KEEP_ATTRS) {
    const v = attrs?.[k];
    if (v === undefined || v === null) continue;
    out[k] = typeof v === 'string' && v.length > 200 ? v.slice(0, 200) : v;
  }
  return out;
}

const toEntity = (s, area) => ({
  entityId: s.entity_id,
  domain: domainOf(s.entity_id),
  state: String(s.state ?? 'unknown').slice(0, 255),
  attributes: reduceAttributes(s.attributes),
  lastChanged: s.last_changed ?? null,
  area: area ?? null,
});

/** Cache mémoire des entités d'UNE instance, filtré dès l'ingestion. Les entités épinglées échappent au filtre et au plafond. */
export function createCache({ filter, maxEntities = 2000 } = {}) {
  const entities = new Map();
  const pinned = new Set();
  let areaOf = new Map(); // entityId → nom de pièce
  let areaNames = new Map(); // area_id → nom
  let truncated = 0;

  const admits = (s) => pinned.has(s.entity_id) || (filter.accepts(s.entity_id, s.attributes?.friendly_name) && (entities.has(s.entity_id) || entities.size < maxEntities));

  return {
    setPinned(ids) {
      pinned.clear();
      for (const id of ids ?? []) if (isEntityId(id)) pinned.add(id);
    },
    isPinned: (id) => pinned.has(id),
    get pinned() { return new Set(pinned); },

    /** Registres HA : area_registry, entity_registry, device_registry (chacun optionnel). */
    setRegistries({ areas = [], entities: ents = [], devices = [] } = {}) {
      areaNames = new Map(areas.map((a) => [a.area_id, String(a.name ?? a.area_id).slice(0, 100)]));
      const deviceArea = new Map(devices.map((d) => [d.id, d.area_id]));
      areaOf = new Map();
      for (const e of ents) {
        const aid = e.area_id ?? (e.device_id ? deviceArea.get(e.device_id) : null);
        if (aid && areaNames.has(aid)) areaOf.set(e.entity_id, areaNames.get(aid));
      }
      for (const [id, ent] of entities) ent.area = areaOf.get(id) ?? null;
    },

    /** Remplace tout le contenu à partir de `get_states`. Retourne { kept, dropped }. */
    load(states = []) {
      entities.clear();
      truncated = 0;
      let dropped = 0;
      // Épinglées d'abord : elles ne doivent jamais être évincées par le plafond.
      const ordered = [...states].sort((a, b) => Number(pinned.has(b.entity_id)) - Number(pinned.has(a.entity_id)));
      for (const s of ordered) {
        if (!isEntityId(s?.entity_id)) { dropped++; continue; }
        if (!admits(s)) { dropped++; if (filter.accepts(s.entity_id, s.attributes?.friendly_name)) truncated++; continue; }
        entities.set(s.entity_id, toEntity(s, areaOf.get(s.entity_id)));
      }
      return { kept: entities.size, dropped };
    },

    /** Applique un `state_changed`. Retourne { entity, previous } si l'entité est suivie, sinon null. */
    apply({ entity_id: id, new_state: next } = {}) {
      if (!isEntityId(id)) return null;
      if (!next) { // entité supprimée
        const prev = entities.get(id);
        entities.delete(id);
        return prev ? { entity: null, previous: prev, removed: true } : null;
      }
      if (!admits(next)) { if (filter.accepts(id, next.attributes?.friendly_name)) truncated++; return null; }
      const previous = entities.get(id) ?? null;
      const entity = toEntity(next, areaOf.get(id));
      entities.set(id, entity);
      return { entity, previous };
    },

    get: (id) => entities.get(id) ?? null,
    get size() { return entities.size; },
    get truncated() { return truncated; },

    /** Recherche paginée : domain, area (nom exact, insensible à la casse), q (sous-chaîne id/nom/état), limit ≤ 200. */
    list({ domain, area, q, limit = 100, offset = 0 } = {}) {
      const needle = q ? String(q).toLowerCase().slice(0, 100) : '';
      const a = area ? String(area).toLowerCase() : '';
      const rows = [];
      for (const e of entities.values()) {
        if (domain && e.domain !== domain) continue;
        if (a && (e.area ?? '').toLowerCase() !== a) continue;
        if (needle && !`${e.entityId} ${e.attributes.friendly_name ?? ''} ${e.area ?? ''}`.toLowerCase().includes(needle)) continue;
        rows.push(e);
      }
      rows.sort((x, y) => x.entityId.localeCompare(y.entityId));
      const lim = Math.min(Math.max(Number(limit) || 100, 1), 200);
      const off = Math.max(Number(offset) || 0, 0);
      return { total: rows.length, items: rows.slice(off, off + lim) };
    },
    areas: () => [...new Set(areaOf.values())].sort((x, y) => x.localeCompare(y)),
    clear() { entities.clear(); },
  };
}
