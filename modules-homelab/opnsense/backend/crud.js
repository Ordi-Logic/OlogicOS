// Couche CRUD générique pour les plugins OPNsense (MVC Phalcon : add* / get* / set* / del* / toggle* / search*).
// Chaque entité est décrite par un `spec` déclaratif : il sert à la fois à VALIDER les entrées (avant tout appel
// réseau), à les convertir vers le format OPNsense (chaînes « 0/1 », listes CSV) et à relire une fiche pour l'édition.
// Aucun secret n'est jamais renvoyé : les champs `secret` sont masqués en lecture et ignorés s'ils sont vides.
import { OpnError } from './client.js';
import { checkUuid, need, ENUM, TXT } from './actions.js';
import { rowsOf, flag, search } from './plugins.js';

export const MASK = '********';
export const NAME_RX = /^[A-Za-z0-9_.:@-]{1,80}$/;
export const HOST_RX = /^(?!-)(?:[A-Za-z0-9.-]{1,253}|[0-9a-fA-F:]{2,45})$/;
export const DOMAIN_RX = /^(?:\*\.)?(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
/** Identifiant d'option OPNsense (uuid, refid de certificat…) : jamais interpolé dans une URL. */
export const REF_RX = /^[A-Za-z0-9-]{6,64}$/;

const bad = () => new OpnError('invalid_input', 400);
const csv = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

// ── Constructeurs de champs ────────────────────────────────────────────────────────────
export const f = {
  name: (o = {}) => ({ t: 'rx', rx: NAME_RX, ...o }),
  text: (o = {}) => ({ t: 'text', max: 255, ...o }),
  host: (o = {}) => ({ t: 'rx', rx: HOST_RX, ...o }),
  rx: (rx, o = {}) => ({ t: 'rx', rx, ...o }),
  int: (min, max, o = {}) => ({ t: 'int', min, max, ...o }),
  bool: (o = {}) => ({ t: 'bool', ...o }),
  enum: (list, o = {}) => ({ t: 'enum', list, ...o }),
  uuid: (o = {}) => ({ t: 'uuid', ...o }),
  uuids: (o = {}) => ({ t: 'uuids', max: 200, ...o }),
  refs: (o = {}) => ({ t: 'refs', max: 100, ...o }),
  list: (rx, o = {}) => ({ t: 'list', rx, max: 50, ...o }),
  secret: (o = {}) => ({ t: 'secret', max: 512, ...o }),
};

function convert(s, v) {
  switch (s.t) {
    case 'rx': return s.blank && v === '' ? '' : need(s.rx, typeof v === 'number' ? String(v) : v);
    case 'text': return TXT(v, s.max);
    case 'int': { const n = Number(v); if (typeof v === 'boolean' || v === '' || !Number.isInteger(n) || n < s.min || n > s.max) throw bad(); return String(n); }
    case 'bool': if (typeof v !== 'boolean') throw bad(); return v ? '1' : '0';
    case 'enum': {
      if (s.blank && v === '') return '';
      ENUM(s.list, v);
      return s.map ? s.map[v] : v;
    }
    case 'uuid': return s.blank && v === '' ? '' : checkUuid(v);
    case 'uuids': case 'refs': case 'list': {
      if (!Array.isArray(v) || v.length > s.max) throw bad();
      const rx = s.t === 'uuids' ? null : s.t === 'refs' ? REF_RX : s.rx;
      return v.map((x) => (rx ? need(rx, x) : checkUuid(x))).join(',');
    }
    case 'secret': {
      if (typeof v !== 'string' || v.length > s.max || /[\r\n]/.test(v)) throw bad();
      return v;
    }
    default: throw bad();
  }
}

/** Entrée utilisateur → corps OPNsense. Clés inconnues refusées ; mode `create` : défauts + champs requis. */
export function buildFrom(spec, input, { create = false, after } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad();
  for (const k of Object.keys(input)) if (!Object.hasOwn(spec, k)) throw bad();
  const out = {};
  for (const [k, s] of Object.entries(spec)) {
    if (s.t === 'virtual') continue; // valeur portée par un champ dynamique, traitée par le hook `after`
    let v = input[k];
    const unset = v === undefined || (s.t === 'secret' && (v === '' || v === MASK)); // secret vide/masqué = inchangé
    if (unset) {
      if (create && s.def !== undefined) v = s.def;
      else if (create && s.req) throw bad();
      else continue;
    }
    out[s.api ?? k] = convert(s, v);
  }
  if (after) after(out, input);
  if (!Object.keys(out).length) throw bad();
  return out;
}

/** Aplatit une fiche `get*` : les listes déroulantes `{clé: {value, selected}}` deviennent la liste CSV des clés sélectionnées. */
export function flatten(node) {
  const out = {};
  for (const [k, v] of Object.entries(node ?? {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = Object.entries(v).filter(([, o]) => o && typeof o === 'object' && (Number(o.selected) === 1 || o.selected === true)).map(([key]) => key).join(',');
    } else out[k] = v ?? '';
  }
  return out;
}

/** Options d'une liste déroulante d'une fiche `get*` → `[{ uuid, name }]` (alimente les listes du formulaire). */
export function optionsOf(node, field) {
  const v = node?.[field];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
  return Object.entries(v).filter(([k]) => k !== '').map(([k, o]) => ({ uuid: k, name: String(o && typeof o === 'object' ? (o.value ?? k) : o ?? k).slice(0, 120) }));
}

/** Fiche OPNsense aplatie → valeurs du formulaire (même domaine que l'entrée) ; secrets masqués. */
export function fromApi(spec, flat, after) {
  const out = {};
  for (const [k, s] of Object.entries(spec)) {
    const raw = flat[s.api ?? k];
    switch (s.t) {
      case 'bool': out[k] = flag(raw); break;
      case 'int': out[k] = raw === '' || raw === undefined ? null : Number(raw); break;
      case 'uuids': case 'refs': case 'list': out[k] = csv(raw); break;
      case 'secret': out[k] = raw ? MASK : ''; break;
      case 'enum': { const rev = s.map ? Object.entries(s.map).find(([, a]) => a === raw)?.[0] : raw; out[k] = rev ?? raw ?? ''; break; }
      default: out[k] = raw ?? '';
    }
  }
  if (after) after(out, flat);
  return out;
}

/** Erreur de validation OPNsense → 422 avec `champ: message` (clé nettoyée, message tronqué ; jamais la valeur saisie). */
export function checkResult(r) {
  if (r?.result === 'failed' || r?.validations) {
    const v = r.validations && typeof r.validations === 'object' ? r.validations : {};
    const fields = Object.entries(v).slice(0, 20).map(([k, m]) => {
      const key = String(k).replace(/^[^.]*\./, '').replace(/[^A-Za-z0-9_.]/g, '').slice(0, 64);
      return `${key}: ${String(Array.isArray(m) ? m[0] : m).replace(/[\r\n]+/g, ' ').slice(0, 200)}`;
    });
    throw Object.assign(new OpnError('VALIDATION', 422), { fields });
  }
  return r;
}

/** Ligne de liste exposée à l'UI : champs communs uniquement (une ligne `search*` peut contenir des secrets : jamais relayée telle quelle). */
const baseNorm = (r) => ({ uuid: r.uuid, enabled: flag(r.enabled ?? '1'), name: r.name ?? r.description ?? null, description: r.description ?? '' });

/**
 * Fabrique d'entité. `names` liste, par opération, les chemins candidats (relatifs à `base`) : les versions du plugin
 * diffèrent (ex. `search` / `searchAccount`). Le premier qui répond autrement que 404 est mémorisé.
 */
export function makeEntity({ base, key, noun, plural = `${noun}s`, names, spec, norm = baseNorm, after = {}, usedBy, label = 'name' }) {
  const N = {
    search: [`search${plural}`], get: [`get${noun}`], add: [`add${noun}`], set: [`set${noun}`], del: [`del${noun}`], toggle: [`toggle${noun}`], ...names,
  };
  const hit = {};
  const call = async (api, op, { suffix = '', body, verb = 'post' }) => {
    const order = hit[op] ? [hit[op], ...N[op].filter((n) => n !== hit[op])] : N[op];
    let last;
    for (const n of order) {
      try {
        const r = verb === 'get' ? await api.get(`${base}/${n}${suffix}`) : await api.post(`${base}/${n}${suffix}`, body);
        hit[op] = n;
        return r;
      } catch (e) { if (e.code !== 'NOT_FOUND') throw e; last = e; }
    }
    throw last ?? new OpnError('NOT_FOUND', 404);
  };

  const ent = {
    key, spec,
    rawRows: async (api) => rowsOf(await call(api, 'search', { body: search })).filter((r) => r.uuid),
    list: async (api) => (await ent.rawRows(api)).map(norm),
    async raw(api, uuid) {
      checkUuid(uuid);
      const r = await call(api, 'get', { suffix: `/${uuid}`, verb: 'get' });
      const node = r?.[key] ?? Object.values(r ?? {}).find((v) => v && typeof v === 'object' && !Array.isArray(v)); // clé de corps variable selon les versions
      if (!node || typeof node !== 'object') throw new OpnError('NOT_FOUND', 404);
      return flatten(node);
    },
    /** Fiche prête à éditer : valeurs du formulaire, secrets masqués. */
    async get(api, uuid) { return { uuid, values: fromApi(spec, await ent.raw(api, uuid), after.read) }; },
    /** Gabarit vide d'un `get*` sans uuid (valeurs par défaut + listes d'options). */
    async template(api) {
      const r = await call(api, 'get', { suffix: '', verb: 'get' });
      return r?.[key] ?? {};
    },
    /** Relit la fiche : liste les champs envoyés que la version du plugin n'expose pas (silencieusement ignorés par OPNsense). */
    async ignoredFields(api, uuid, sent) {
      try {
        const flat = await ent.raw(api, uuid);
        return Object.keys(sent).filter((k) => !(k in flat));
      } catch { return []; } // lecture impossible : on ne prétend rien
    },
    async create(api, input, { verify = false } = {}) {
      const body = buildFrom(spec, input, { create: true, after: after.build });
      const r = checkResult(await call(api, 'add', { body: { [key]: body } }));
      if (typeof r?.uuid !== 'string') throw new OpnError('PROTOCOL', 502);
      const ignored = verify ? await ent.ignoredFields(api, r.uuid, body) : [];
      return { uuid: r.uuid, ...(ignored.length ? { ignored } : {}) };
    },
    async update(api, uuid, input, { verify = false } = {}) {
      checkUuid(uuid);
      const body = buildFrom(spec, input, { after: after.build });
      checkResult(await call(api, 'set', { suffix: `/${uuid}`, body: { [key]: body } }));
      const ignored = verify ? await ent.ignoredFields(api, uuid, body) : [];
      return { uuid, ...(ignored.length ? { ignored } : {}) };
    },
    /** Rétablit une fiche aplatie (domaine API) lue plus tôt avec `raw` : rollback d'une mise à jour. */
    async restore(api, uuid, flat) {
      checkUuid(uuid);
      const { uuid: _u, ...rest } = flat;
      checkResult(await call(api, 'set', { suffix: `/${uuid}`, body: { [key]: rest } }));
      return { uuid };
    },
    async clone(api, uuid) {
      const flat = await ent.raw(api, uuid);
      delete flat.uuid;
      flat[label] = `${String(flat[label] ?? 'copy').slice(0, 70)}-copy`;
      const r = checkResult(await call(api, 'add', { body: { [key]: flat } }));
      if (typeof r?.uuid !== 'string') throw new OpnError('PROTOCOL', 502);
      return { uuid: r.uuid };
    },
    /** Vrai si une autre entité référence cet uuid (ex. real server membre d'un backend). */
    async isUsed(api, uuid) {
      for (const [other, field] of usedBy?.() ?? []) {
        for (const row of (await other.rawRows(api)).slice(0, 200)) {
          if (csv((await other.raw(api, row.uuid))[field]).includes(uuid)) return true;
        }
      }
      return false;
    },
    /** Suppression sans contrôle de références : réservée au rollback d'objets créés par nous-mêmes. */
    async destroy(api, uuid) { checkUuid(uuid); await call(api, 'del', { suffix: `/${uuid}` }); return { uuid }; },
    async remove(api, uuid) {
      checkUuid(uuid);
      if (await ent.isUsed(api, uuid)) throw new OpnError('IN_USE', 409);
      const r = await call(api, 'del', { suffix: `/${uuid}` });
      if (/not found/i.test(String(r?.result ?? ''))) throw new OpnError('NOT_FOUND', 404);
      checkResult(r);
      return { uuid, deleted: true };
    },
    async toggle(api, uuid, enabled) {
      checkUuid(uuid);
      const r = await call(api, 'toggle', { suffix: `/${uuid}/${enabled ? 1 : 0}` });
      return { uuid, enabled: r?.result ? /enabled/i.test(r.result) : !!enabled };
    },
  };
  return ent;
}
