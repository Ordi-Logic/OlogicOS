// Commandes raw IPMI de régulation des ventilateurs, par constructeur. Octets fixes + un pourcentage validé.
import { hexByte, OobError } from './validate.js';

const dell = {
  manual: () => [['raw', '0x30', '0x30', '0x01', '0x00']],
  auto: () => [['raw', '0x30', '0x30', '0x01', '0x01']],
  speed: (pct) => [['raw', '0x30', '0x30', '0x02', '0xff', hexByte(pct)]],
};
// Supermicro : mode « Full » (0x01) requis pour piloter les zones ; « Standard » (0x00) = régulation BMC.
const supermicro = {
  manual: () => [['raw', '0x30', '0x45', '0x01', '0x01']],
  auto: () => [['raw', '0x30', '0x45', '0x01', '0x00']],
  speed: (pct) => [0x00, 0x01].map((zone) => ['raw', '0x30', '0x70', '0x66', '0x01', `0x0${zone}`, hexByte(pct)]),
};
const TABLE = { 'dell-idrac': dell, 'supermicro-ipmi': supermicro };

export const supportsFanControl = (vendor) => vendor in TABLE;
export function fanCommands(vendor) {
  const v = TABLE[vendor];
  if (!v) throw new OobError('UNSUPPORTED');
  return v;
}
