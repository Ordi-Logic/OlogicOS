import iosDriver from './cisco-ios.js';
import sxb from './cisco-sxb-cli.js';
import omada from './omada-cli.js';
import snmpGeneric from './snmp-generic.js';
import { checkTemplate, NetError } from '../validate.js';

const DRIVERS = { 'cisco-ios': iosDriver, 'cisco-sxb-cli': sxb, 'omada-cli': omada, 'snmp-generic': snmpGeneric };
export const driverFor = (osFamily) => DRIVERS[osFamily] ?? null;

/** Lignes de sous-commande d'une action : surcharge du modèle (validée) ou défaut du driver. */
export function actionLines(driver, model, action) {
  const o = model.commands?.[action];
  if (o !== undefined) return [checkTemplate(o)];
  const d = driver.actions?.[action];
  if (!d) throw new NetError('UNSUPPORTED');
  return d.map(checkTemplate);
}
export const saveCommand = (driver, model) => {
  const o = model.commands?.save;
  return { ...driver.save, command: o !== undefined ? checkTemplate(o) : driver.save?.command };
};
export const runningConfigCommand = (driver, model) => (model.commands?.runningConfig !== undefined ? checkTemplate(model.commands.runningConfig) : driver.cmd.runningConfig);

/**
 * Capacités *candidates* d'un (modèle, pilote), avant détection sur l'équipement :
 * `{ dhcpServer, arpTable, macTable, dhcpReservations }`. Un switch L2 pur n'a ni serveur DHCP ni ARP.
 */
export function candidateFeatures(model, driver) {
  const f = driver?.features ?? {};
  const l3 = model?.deviceType !== 'switch' || model?.capabilities?.supportsRoutingTable === true;
  const dhcpServer = !!f.dhcpServer && l3 && !!driver.cmd?.dhcpBindings;
  return {
    dhcpServer,
    arpTable: !!f.arpTable && (l3 || driver?.id === 'snmp-generic'),
    macTable: !!f.macTable,
    dhcpReservations: dhcpServer && !!f.dhcpReservations && !!driver.dhcpActions?.reserve,
  };
}

/**
 * Voisins LLDP / CDP *candidats* : commande CLI déclarée par le pilote, ou SNMP (LLDP-MIB / CISCO-CDP-MIB) si le modèle l'autorise.
 * Confirmés ensuite à l'exécution (réponse valide) dans `capabilities.lldp` / `capabilities.cdp`.
 */
export function neighborFeatures(model, driver) {
  const snmp = model?.capabilities?.supportsSnmp === true;
  return { lldp: !!driver?.cmd?.lldp || snmp, cdp: !!driver?.cmd?.cdp || snmp, snmp };
}
