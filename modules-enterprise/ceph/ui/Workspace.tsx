import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import Overview from './tabs/Overview';
import Resource, { type Column, type RowAction } from './tabs/Resource';
import { MODULE, useSnapshot } from './useCeph';

type Row = Record<string, unknown>;
const col = (key: string, label = `col.${key}`): Column => ({ key, label });
const osdAct = (id: string, action: string, extra: Partial<RowAction> = {}): RowAction => ({
  id, label: `act.${id}`, action, body: (r: Row) => ({ id: r.osd, ...(id === 'deepScrub' ? { deep: true } : { action: id }) }), ...extra,
});

interface TabDef { id: string; resource: string; rowKey: string; columns: Column[]; actions?: RowAction[]; admin?: boolean }
const TABS: TabDef[] = [
  { id: 'osds', resource: 'osds', rowKey: 'osd', columns: [col('osd'), col('host'), col('up'), col('in'), col('state')],
    actions: [osdAct('out', 'osd_mark'), osdAct('in', 'osd_mark'), { id: 'scrub', label: 'act.scrub', action: 'osd_scrub', body: (r) => ({ id: r.osd }) }] },
  { id: 'pools', resource: 'pools', rowKey: 'pool_name', columns: [col('pool_name'), col('type'), col('size'), col('pg_num'), col('application_metadata')],
    actions: [{ id: 'delete', label: 'act.delete', action: 'pool_delete', body: (r) => ({ name: r.pool_name }), confirm: (r) => String(r.pool_name) }] },
  { id: 'rbd', resource: 'rbdImages', rowKey: 'name', columns: [col('pool_name'), col('name'), col('size'), col('num_objs')] },
  { id: 'cephfs', resource: 'cephfs', rowKey: 'id', columns: [col('id'), col('mdsmap')] },
  { id: 'rgw', resource: 'rgwBuckets', rowKey: 'bucket', columns: [col('bucket'), col('owner'), col('num_shards')] },
  { id: 'orch', resource: 'daemons', rowKey: 'daemon_name', columns: [col('daemon_name'), col('hostname'), col('status_desc'), col('version')],
    actions: [{ id: 'restart', label: 'act.restart', action: 'daemon_action', body: (r) => ({ daemon: r.daemon_name, action: 'restart' }) }] },
  { id: 'flags', resource: 'flags', rowKey: 'flag', columns: [col('flag')] },
  { id: 'auth', resource: 'authUsers', rowKey: 'entity', columns: [col('entity'), col('caps')], admin: true,
    actions: [{ id: 'delete', label: 'act.delete', action: 'auth_user_delete', body: (r) => ({ entity: r.entity }), confirm: (r) => String(r.entity) }] },
];

function One({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:ceph');
  const { snapshot, readOnly, error, status, refresh } = useSnapshot(instanceId);
  const isOperator = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<string>('overview');
  const def = TABS.find((x) => x.id === tab);
  const canWrite = isOperator && !readOnly;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className={`rounded border px-2 py-0.5 text-xs ${readOnly ? 'border-hud-ok text-hud-ok' : 'border-hud-warn text-hud-warn'}`} data-testid="ceph-mode">{readOnly ? t('mode.readOnly') : t('mode.readWrite')}</span>
        <Button className="ml-auto" disabled={!isOperator} onClick={() => { void refresh(); }}>{t('refresh')}</Button>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {snapshot?.error && <p role="alert" className="w-full text-sm text-hud-danger">{t(`errors.${snapshot.error}`, { defaultValue: t('errors.error') })}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {[{ id: 'overview' }, ...TABS.filter((x) => !x.admin || isOperator)].map((x) => (
          <button key={x.id} role="tab" type="button" aria-selected={tab === x.id}
            className={`px-3 py-1.5 text-sm ${tab === x.id ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(x.id)}>{t(`tabs.${x.id}`)}</button>))}
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-auto">
        {!def ? (snapshot && snapshot.status !== 'down' ? <Overview snapshot={snapshot} /> : <p className="text-sm text-hud-muted">{t('loading')}</p>)
          : <Resource key={def.id} instanceId={instanceId} resource={def.resource} columns={def.columns} rowKey={def.rowKey} actions={def.actions} canWrite={canWrite} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:ceph');
  const { data: instances = [] } = useInstances(MODULE);
  const [picked, setPicked] = useState<string | undefined>(initialInstanceId);
  const current = picked ?? instances[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 bg-hud-surface p-4 text-hud-primary">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId={MODULE} value={current} onChange={setPicked} /></div>
      </div>
      {current ? <One key={current} instanceId={current} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
