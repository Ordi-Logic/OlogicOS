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
