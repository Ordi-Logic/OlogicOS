import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import { fmtNum, fmtW, healthText, type Health, type Snapshot } from '../useServerOob';

const H = ({ h }: { h: Health }) => {
  const { t } = useTranslation('mod:server-oob');
  return <span className={healthText(h)}>{h ? t(`health.${h}`) : '—'}</span>;
};

export default function Inventory({ snapshot: s }: { snapshot: Snapshot }) {
  const { t } = useTranslation('mod:server-oob');
  const id = s.identity;
  const rows: [string, string | null][] = [
    ['model', id.model], ['serviceTag', id.serviceTag], ['serial', id.serial], ['bios', id.biosVersion], ['bmc', id.bmcFirmware], ['vendor', t(`vendors.${id.vendor}`, { defaultValue: id.vendor })],
  ];
  return (
    <div className="flex flex-col gap-4" data-testid="oob-inventory">
      <div className="grid gap-4 lg:grid-cols-2">
        <HudPanel title={t('inventory.identity')}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 p-3 text-sm">
            {rows.map(([k, v]) => (<Fragment key={k}><dt className="text-hud-muted">{t(`inventory.${k}`)}</dt><dd data-testid={`oob-id-${k}`}>{v ?? '—'}</dd></Fragment>))}
          </dl>
        </HudPanel>
        <HudPanel title={t('inventory.psu')}>
          <table className="w-full text-sm" data-testid="oob-psus">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('table.name')}</th><th>{t('table.volts')}</th><th>{t('table.capacity')}</th><th>{t('table.status')}</th></tr></thead>
            <tbody>
              {s.power.psus.length === 0 && <tr><td className="px-3 py-2 text-hud-muted" colSpan={4}>{t('none')}</td></tr>}
              {s.power.psus.map((p) => (
                <tr key={p.name} className="border-t border-hud-border/50"><td className="px-3 py-1.5">{p.name}</td><td className="tabular-nums">{p.inputVolts === null ? '—' : `${fmtNum(p.inputVolts)} ${t('unit.volt')}`}</td><td className="tabular-nums">{fmtW(p.capacityW, t)}</td><td><H h={p.health} /></td></tr>))}
            </tbody>
          </table>
        </HudPanel>
      </div>
      <HudPanel title={t('inventory.storage')}>
        <div className="flex flex-col gap-2 p-3 text-sm">
          {s.storage.controllers.length === 0 && <p className="text-hud-muted">{t('none')}</p>}
          {s.storage.controllers.map((c) => (<p key={c.name}>{c.name}{c.model ? ` · ${c.model}` : ''} <H h={c.health} /></p>))}
          {s.storage.drives.length > 0 && (
            <table className="w-full" data-testid="oob-drives">
              <thead><tr className="text-left text-hud-muted"><th>{t('table.name')}</th><th>{t('table.model')}</th><th>{t('table.size')}</th><th>{t('table.media')}</th><th>{t('table.status')}</th></tr></thead>
              <tbody>{s.storage.drives.map((d) => (
                <tr key={`${d.controller}/${d.name}`} className="border-t border-hud-border/50"><td className="py-1">{d.name}</td><td>{d.model ?? '—'}</td><td className="tabular-nums">{d.capacityGB === null ? '—' : `${d.capacityGB} ${t('unit.gb')}`}</td><td>{d.media ?? '—'}</td>
                  <td>{d.predictedFailure ? <span className="text-hud-danger">{t('inventory.predicted')}</span> : <H h={d.health} />}</td></tr>))}</tbody>
            </table>)}
        </div>
      </HudPanel>
      <HudPanel title={t('inventory.memory')}>
        <table className="w-full text-sm" data-testid="oob-memory">
          <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('table.name')}</th><th>{t('table.size')}</th><th>{t('table.ecc')}</th><th>{t('table.status')}</th></tr></thead>
          <tbody>
            {s.memory.length === 0 && <tr><td className="px-3 py-2 text-hud-muted" colSpan={4}>{t('none')}</td></tr>}
            {s.memory.map((m) => (
              <tr key={m.name} className="border-t border-hud-border/50"><td className="px-3 py-1.5">{m.name}</td><td className="tabular-nums">{m.capacityMiB === null ? '—' : `${Math.round(m.capacityMiB / 1024)} ${t('unit.gb')}`}</td>
                <td className={`tabular-nums ${(m.eccUncorrectable ?? 0) > 0 ? 'text-hud-danger' : (m.eccCorrectable ?? 0) > 0 ? 'text-hud-warn' : ''}`}>{m.eccCorrectable === null ? '—' : `${m.eccCorrectable} / ${m.eccUncorrectable ?? 0}`}</td><td><H h={m.health} /></td></tr>))}
          </tbody>
        </table>
      </HudPanel>
    </div>
  );
}
