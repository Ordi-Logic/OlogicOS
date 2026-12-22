import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { DbEditor } from './DbEditor';
import { TagGenerator } from './TagGenerator';
import { emptyDb, type DbDef } from './data-types';

interface Props {
  enabled: boolean; globs: string; maxBytes: string; maxTags: string; dbs: DbDef[];
  onField: (k: string, v: string | boolean) => void; onDbs: (v: DbDef[]) => void;
}

/** Onglet « Modèles & données » : remplacement de balises dans les pages HTML, bases attachées, générateur de balise. */
export function DataTab({ enabled, globs, maxBytes, maxTags, dbs, onField, onDbs }: Props) {
  const { t } = useTranslation('mod:web-server');
  const setDb = (i: number, v: DbDef) => onDbs(dbs.map((d, k) => (k === i ? v : d)));
  return (
    <div className="flex flex-col gap-3" data-testid="ws-tab-data">
      <HudPanel title={t('settings.data.title')} className="shrink-0 [&>div]:overflow-visible">
        <div className="flex flex-col gap-2">
          <p className="text-xs text-hud-muted">{t('settings.data.intro')}</p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => onField('tplEnabled', e.target.checked)} data-testid="ws-field-tplEnabled" />{t('module.fields.tplEnabled')}</label>
          {enabled && (
            <>
              <label className="flex flex-col gap-1 text-sm">{t('module.fields.tplGlobs')}
                <textarea className={`${inputClass} h-14 font-mono text-xs`} value={globs} placeholder={t('settings.hints.tplGlobs')} onChange={(e) => onField('tplGlobs', e.target.value)} data-testid="ws-field-tplGlobs" />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1 text-sm">{t('module.fields.tplMaxBytes')}<input className={inputClass} type="number" min={1024} max={2097152} value={maxBytes} placeholder="1048576" onChange={(e) => onField('tplMaxBytes', e.target.value)} /></label>
                <label className="flex flex-col gap-1 text-sm">{t('module.fields.tplMaxTags')}<input className={inputClass} type="number" min={1} max={20} value={maxTags} placeholder="20" onChange={(e) => onField('tplMaxTags', e.target.value)} /></label>
              </div>
            </>
          )}
        </div>
      </HudPanel>
      <HudPanel title={t('settings.data.databases')} className="shrink-0 [&>div]:overflow-visible">
        <div className="flex flex-col gap-2">
          <p className="text-xs text-hud-muted">{t('settings.data.databasesHint')}</p>
          {dbs.map((d, i) => (
            <div key={i} className="flex flex-col gap-1">
              <DbEditor value={d} onChange={(v) => setDb(i, v)} withAlias testid={`ws-db-${i}`} />
              <div><Button onClick={() => onDbs(dbs.filter((_, k) => k !== i))}>{t('settings.data.removeDb')}</Button></div>
            </div>
          ))}
          {dbs.length < 10 && <div><Button onClick={() => onDbs([...dbs, emptyDb(dbs.length ? `db${dbs.length + 1}` : 'main')])} data-testid="ws-add-db">{t('settings.data.addDb')}</Button></div>}
        </div>
      </HudPanel>
      <HudPanel title={t('settings.data.gen.panel')} className="shrink-0 [&>div]:overflow-visible">
        <TagGenerator dbs={dbs} />
      </HudPanel>
    </div>
  );
}
