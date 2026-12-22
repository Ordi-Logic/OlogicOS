import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, inputClass } from '@ologicos/sdk';
import { base, enc, type Collection } from '../useMongo';

export interface Selected { db: string; coll: string }

/** Sélecteur base → collection (liste chargée à la demande). */
export default function CollectionPicker({ instanceId, value, onChange }: { instanceId: string; value: Selected | null; onChange: (s: Selected | null) => void }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const [dbs, setDbs] = useState<string[]>([]);
  const [colls, setColls] = useState<Collection[]>([]);
  useEffect(() => {
    let alive = true;
    apiFetch<{ databases: { name: string }[] }>(`${base(instanceId)}/databases`).then((r) => { if (alive) setDbs(r.databases.map((d) => d.name)); }).catch(() => { if (alive) setDbs([]); });
    return () => { alive = false; };
  }, [instanceId]);
  const db = value?.db ?? '';
  useEffect(() => {
    if (!db) { setColls([]); return undefined; }
    let alive = true;
    apiFetch<{ collections: Collection[] }>(`${base(instanceId)}/databases/${enc(db)}/collections`).then((r) => { if (alive) setColls(r.collections.filter((c) => c.type !== 'view').sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))); }).catch(() => { if (alive) setColls([]); });
    return () => { alive = false; };
  }, [instanceId, db]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1 text-sm"><span className="hud-label">{t('explorer.database')}</span>
        <select className={inputClass} value={db} onChange={(e) => onChange(e.target.value ? { db: e.target.value, coll: '' } : null)} data-testid="mongo-pick-db">
          <option value="">—</option>{dbs.map((d) => <option key={d} value={d}>{d}</option>)}
        </select></label>
      <label className="flex items-center gap-1 text-sm"><span className="hud-label">{t('explorer.collection')}</span>
        <select className={inputClass} value={value?.coll ?? ''} disabled={!db} onChange={(e) => onChange({ db, coll: e.target.value })} data-testid="mongo-pick-coll">
          <option value="">—</option>{colls.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
        </select></label>
    </div>
  );
}
