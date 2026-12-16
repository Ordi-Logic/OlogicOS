// Liaison coffre ↔ champs de configuration d'un module, décrite par `instanceConfig.credentialSlots` du manifeste. Pur, sans E/S.
import { isSecretField } from '../instances/validate.js';
import { CREDENTIAL_TYPES, PUBLIC_PAYLOAD_KEYS, payloadKeysOf } from './types.js';
import { vaultError } from './errors.js';

export const slotsOf = (manifest) => manifest?.instanceConfig?.credentialSlots ?? [];
export const slotFor = (manifest, slotId) => slotsOf(manifest).find((s) => s.id === slotId) ?? null;

/** Champs de config pilotés par un slot, tous types confondus (hors `set`). */
export const fieldsOfSlot = (slot) => [...new Set(slot.accepts.flatMap((a) => Object.values(a.map)))];

/** Contrôles de manifeste que JSON Schema n'exprime pas. */
export function slotErrors(manifest) {
  const errs = [];
  const fields = new Map((manifest.instanceConfig?.schema ?? []).map((f) => [f.key, f]));
  const seen = new Set(); const owner = new Map();
  for (const slot of slotsOf(manifest)) {
    if (seen.has(slot.id)) errs.push(`credentialSlots "${slot.id}" en double`);
    seen.add(slot.id);
    for (const key of fieldsOfSlot(slot)) {
      if (owner.has(key)) errs.push(`credentialSlots : champ "${key}" piloté par deux slots ("${owner.get(key)}", "${slot.id}")`);
      owner.set(key, slot.id);
    }
    for (const a of slot.accepts) {
      if (!CREDENTIAL_TYPES.includes(a.type)) { errs.push(`credentialSlots "${slot.id}" : type "${a.type}" inconnu`); continue; }
      for (const [from, to] of Object.entries(a.map)) {
        const f = fields.get(to);
        if (!payloadKeysOf(a.type).includes(from)) errs.push(`credentialSlots "${slot.id}" : "${from}" n'existe pas dans le type ${a.type}`);
        if (!f) errs.push(`credentialSlots "${slot.id}" : champ "${to}" absent du schéma`);
        else if (!PUBLIC_PAYLOAD_KEYS.has(from) && !isSecretField(f)) errs.push(`credentialSlots "${slot.id}" : "${from}" est sensible, le champ "${to}" doit être secret`);
      }
      for (const k of Object.keys(a.set ?? {})) {
        const f = fields.get(k);
        if (!f || isSecretField(f)) errs.push(`credentialSlots "${slot.id}" : set.${k} doit viser un champ non secret du schéma`);
      }
    }
  }
  return errs;
}

/**
 * Applique une entrée déchiffrée à un slot.
 * @returns {{ values: object, clear: string[] }} `values` = champs à superposer, `clear` = champs du slot non fournis par l'entrée.
 */
export function applySlot(manifest, slot, type, payload) {
  const accept = slot.accepts.find((a) => a.type === type);
  if (!accept) throw vaultError(400, 'VAULT_INCOMPATIBLE', { slot: slot.id, reason: 'type' });
  // Une clé protégée par passphrase est inutilisable si le module n'a aucun champ pour la recevoir.
  if (payload.passphrase && !accept.map.passphrase) throw vaultError(400, 'VAULT_INCOMPATIBLE', { slot: slot.id, reason: 'passphrase' });
  for (const [k, allowed] of Object.entries(accept.requires ?? {})) {
    if (!allowed.includes(payload[k])) throw vaultError(400, 'VAULT_INCOMPATIBLE', { slot: slot.id, reason: k });
  }
  const byKey = new Map(manifest.instanceConfig.schema.map((f) => [f.key, f]));
  const values = {};
  for (const [from, to] of Object.entries(accept.map)) {
    let v = payload[from];
    if (v === undefined || v === '') {
      if (byKey.get(to)?.required) throw vaultError(400, 'VAULT_INCOMPATIBLE', { slot: slot.id, reason: from });
      continue;
    }
    const table = accept.values?.[from];
    if (table) {
      if (!Object.hasOwn(table, v)) throw vaultError(400, 'VAULT_INCOMPATIBLE', { slot: slot.id, reason: from });
      v = table[v];
    }
    values[to] = v;
  }
  const clear = fieldsOfSlot(slot).filter((k) => !Object.hasOwn(values, k));
  return { values: { ...values, ...(accept.set ?? {}) }, clear };
}
