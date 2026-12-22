// Registre matériel des points d'accès Cisco Aironet supportés (affichage enrichi dans l'interface).
// Valeurs issues des fiches techniques publiques (série 802.11ac Wave 2) ; `fra` = Flexible Radio Assignment
// (radio XOR 2,4/5 GHz → mode Dual-5GHz). À vérifier sur votre matériel/firmware : jamais utilisé pour décider d'une action.
export const AP_MODELS = {
  'AIR-AP3802I': { family: '3800', label: 'Aironet 3802i', standard: '802.11ac Wave 2', mimo: '4x4:3', mu_mimo: true, fra: true, dual5: true, poe: '802.3at', antenna: 'internal' },
  'AIR-AP3802E': { family: '3800', label: 'Aironet 3802e', standard: '802.11ac Wave 2', mimo: '4x4:3', mu_mimo: true, fra: true, dual5: true, poe: '802.3at', antenna: 'external' },
  'AIR-AP2802I': { family: '2800', label: 'Aironet 2802i', standard: '802.11ac Wave 2', mimo: '4x4:3', mu_mimo: true, fra: true, dual5: true, poe: '802.3at', antenna: 'internal' },
  'AIR-AP2802E': { family: '2800', label: 'Aironet 2802e', standard: '802.11ac Wave 2', mimo: '4x4:3', mu_mimo: true, fra: true, dual5: true, poe: '802.3at', antenna: 'external' },
  'AIR-AP1852I': { family: '1850', label: 'Aironet 1852i', standard: '802.11ac Wave 2', mimo: '4x4:3', mu_mimo: true, fra: true, dual5: true, poe: '802.3at', antenna: 'internal' },
  'AIR-AP1832I': { family: '1830', label: 'Aironet 1832i', standard: '802.11ac Wave 2', mimo: '3x3:2', mu_mimo: true, fra: false, dual5: false, poe: '802.3at', antenna: 'internal' },
};

/** `AIR-AP3802I-A-K9` → clé du registre ; null si modèle inconnu (jamais une erreur). */
export function modelKey(sku) {
  const m = /^(AIR-AP\d{4}[IE])(?:-|$)/i.exec(String(sku ?? '').trim());
  const key = m?.[1]?.toUpperCase();
  return key && AP_MODELS[key] ? key : null;
}
export const modelInfo = (sku) => { const k = modelKey(sku); return k ? { key: k, ...AP_MODELS[k] } : null; };
