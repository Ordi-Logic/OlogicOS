import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { DbEditor } from './DbEditor';
import { METHODS_OF, OPS, type DbDef, type EndpointDef } from './data-types';

interface Props {
  enabled: boolean; authRequired: boolean; prefix: string; docs: boolean; rate: string; bodyMax: string;
  db: DbDef; endpoints: EndpointDef[]; onField: (k: string, v: string | boolean) => void; onDb: (v: DbDef) => void; onEndpoints: (v: EndpointDef[]) => void;
}

const newEndpoint = (n: number): EndpointDef => ({ id: `ep${n}`, method: 'GET', op: 'list', path: '/items', table: '', where: '', fields: '', order: '', maxLimit: 100, body: [], summary: '' });

/** Onglet « API » : base dédiée, endpoints REST explicites, documentation OpenAPI/Swagger. Réservé aux sites authentifiés. */
export function ApiTab({ enabled, authRequired, prefix, docs, rate, bodyMax, db, endpoints, onField, onDb, onEndpoints }: Props) {
  const { t } = useTranslation('mod:web-server');
  const set = (i: number, patch: Partial<EndpointDef>) => onEndpoints(endpoints.map((e, k) => (k === i ? { ...e, ...patch } : e)));
  const setOp = (i: number, op: EndpointDef['op']) => set(i, { op, method: METHODS_OF[op][0], ...(op === 'insert' || op === 'update' ? {} : { body: [] }) });
  const writable = (e: EndpointDef) => e.op === 'insert' || e.op === 'update';
  const keyed = (e: EndpointDef) => e.op === 'update' || e.op === 'delete';
  return (
    <div className="flex flex-col gap-3" data-testid="ws-tab-api">
      <HudPanel title={t('settings.api.title')} className="shrink-0 [&>div]:overflow-visible">
        <div className="flex flex-col gap-2">
          <p className="text-xs text-hud-muted">{t('settings.api.intro')}</p>
          {!authRequired && <p className="text-sm text-hud-warn" role="status" data-testid="ws-api-needs-auth">{t('settings.api.needsAuth')}</p>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled && authRequired} disabled={!authRequired} onChange={(e) => onField('apiEnabled', e.target.checked)} data-testid="ws-field-apiEnabled" />{t('module.fields.apiEnabled')}</label>
          {enabled && authRequired && (
            <>
              <p className="text-xs text-hud-muted">{t('settings.api.proxyHint')}</p>
              <div className="grid grid-cols-3 gap-2">
                <label className="flex flex-col gap-1 text-sm">{t('module.fields.apiPrefix')}<input className={inputClass} value={prefix} placeholder="/api" onChange={(e) => onField('apiPrefix', e.target.value)} data-testid="ws-field-apiPrefix" /></label>
                <label className="flex flex-col gap-1 text-sm">{t('module.fields.apiRateLimitPerMin')}<input className={inputClass} type="number" min={0} max={100000} value={rate} onChange={(e) => onField('apiRateLimitPerMin', e.target.value)} /></label>
                <label className="flex flex-col gap-1 text-sm">{t('module.fields.apiBodyMaxBytes')}<input className={inputClass} type="number" min={256} max={65536} value={bodyMax} placeholder="16384" onChange={(e) => onField('apiBodyMaxBytes', e.target.value)} /></label>
              </div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={docs} onChange={(e) => onField('apiDocs', e.target.checked)} data-testid="ws-field-apiDocs" />{t('module.fields.apiDocs')}</label>
              {docs && <p className="text-xs text-hud-muted">{t('settings.api.docsHint', { docs: `${prefix || '/api'}/docs`, spec: `${prefix || '/api'}/openapi.json` })}</p>}
            </>
          )}
        </div>
      </HudPanel>
      {enabled && authRequired && (
        <>
          <HudPanel title={t('settings.api.database')} className="shrink-0 [&>div]:overflow-visible">
            <div className="flex flex-col gap-2">
              <p className="text-xs text-hud-muted">{t('settings.api.databaseHint')}</p>
              <DbEditor value={db} onChange={onDb} testid="ws-api-db" />
            </div>
          </HudPanel>
          <HudPanel title={t('settings.api.endpoints')} className="shrink-0 [&>div]:overflow-visible">
            <div className="flex flex-col gap-2" data-testid="ws-api-endpoints">
              <p className="text-xs text-hud-muted">{t('settings.api.endpointsHint')}</p>
              {endpoints.map((e, i) => {
                const table = db.tables.find((x) => x.name === e.table);
                return (
                  <div key={i} className="flex flex-col gap-2 rounded-md border border-hud-border p-2" data-testid={`ws-endpoint-${i}`}>
                    <div className="grid grid-cols-4 gap-2">
                      <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.id')}<input className={inputClass} value={e.id} onChange={(x) => set(i, { id: x.target.value.replace(/[^A-Za-z0-9_-]/g, '') })} /></label>
                      <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.op')}
                        <select className={inputClass} value={e.op} onChange={(x) => setOp(i, x.target.value as EndpointDef['op'])}>{OPS.map((o) => <option key={o} value={o}>{t(`settings.api.ops.${o}`)}</option>)}</select>
                      </label>
                      <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.method')}
                        <select className={inputClass} value={e.method} onChange={(x) => set(i, { method: x.target.value })}>{METHODS_OF[e.op].map((m) => <option key={m} value={m}>{m}</option>)}</select>
                      </label>
                      <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.table')}
                        <select className={inputClass} value={e.table} onChange={(x) => set(i, { table: x.target.value, fields: '', order: '', body: [] })}><option value="">—</option>{db.tables.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}</select>
                      </label>
                    </div>
                    <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.path')}<input className={`${inputClass} font-mono`} value={e.path} placeholder="/orders/:id" onChange={(x) => set(i, { path: x.target.value })} /></label>
                    {(e.op !== 'insert') && (
                      <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.where')}<input className={`${inputClass} font-mono`} value={e.where} placeholder={keyed(e) || e.op === 'get' ? 'id = :path.id' : 'status = :q.status'} onChange={(x) => set(i, { where: x.target.value })} /></label>
                    )}
                    {keyed(e) && <p className="text-xs text-hud-muted">{table?.key ? t('settings.api.ep.keyHint', { key: table.key }) : t('settings.api.ep.noKey')}</p>}
                    {(e.op === 'list' || e.op === 'get') && (
                      <div className="grid grid-cols-3 gap-2">
                        <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.fields')}<input className={inputClass} value={e.fields} placeholder={table?.columns.join(',')} onChange={(x) => set(i, { fields: x.target.value })} /></label>
                        <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.order')}<input className={inputClass} value={e.order} placeholder="-id" onChange={(x) => set(i, { order: x.target.value })} /></label>
                        {e.op === 'list' && <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.maxLimit')}<input className={inputClass} type="number" min={1} max={1000} value={e.maxLimit} onChange={(x) => set(i, { maxLimit: Number(x.target.value) || 100 })} /></label>}
                      </div>
                    )}
                    {writable(e) && table && (
                      <div className="flex flex-col gap-1 text-xs">{t('settings.api.ep.body')}
                        <div className="flex flex-wrap gap-x-3 gap-y-1">{table.columns.filter((c) => c !== table.key || e.op === 'insert').map((c) => <label key={c} className="flex items-center gap-1"><input type="checkbox" checked={e.body.includes(c)} onChange={() => set(i, { body: e.body.includes(c) ? e.body.filter((x) => x !== c) : [...e.body, c] })} />{c}</label>)}</div>
                      </div>
                    )}
                    <label className="flex flex-col gap-1 text-xs">{t('settings.api.ep.summary')}<input className={inputClass} value={e.summary} maxLength={200} onChange={(x) => set(i, { summary: x.target.value })} /></label>
                    <div><Button onClick={() => onEndpoints(endpoints.filter((_, k) => k !== i))}>{t('settings.api.ep.remove')}</Button></div>
                  </div>
                );
              })}
              {endpoints.length < 100 && <div><Button onClick={() => onEndpoints([...endpoints, newEndpoint(endpoints.length + 1)])} disabled={!db.tables.length} data-testid="ws-add-endpoint">{t('settings.api.ep.add')}</Button></div>}
            </div>
          </HudPanel>
        </>
      )}
    </div>
  );
}
