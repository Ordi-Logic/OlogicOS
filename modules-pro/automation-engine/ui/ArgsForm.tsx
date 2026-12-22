import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import type { SchemaProp, ToolDef } from './api';

export interface Variable { value: string; label: string }

/** Insertion d'une variable {{…}} à la fin d'un champ. */
export function VarInsert({ vars, onPick, label }: { vars: Variable[]; onPick: (v: string) => void; label: string }) {
  const { t } = useTranslation('mod:automation-engine');
  return (
    <select aria-label={label} className={`${inputClass} !w-auto max-w-[9rem]`} value="" onChange={(e) => { if (e.target.value) onPick(e.target.value); }}>
      <option value="">{t('builder.insertVar')}</option>
      {vars.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
    </select>
  );
}

const NUM = /^-?\d+(\.\d+)?$/;
const coerce = (type: string | undefined, raw: string): unknown => {
  if (raw === '') return undefined;
  if ((type === 'integer' || type === 'number') && NUM.test(raw)) return Number(raw);
  if (type === 'boolean' && (raw === 'true' || raw === 'false')) return raw === 'true';
  return raw; // texte ou gabarit {{…}} (validé par le serveur)
};
const show = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Formulaire généré depuis l'inputSchema (JSON Schema) d'un outil MCP, `instanceId` exclu (géré à part). */
export default function ArgsForm({ tool, value, onChange, vars }: { tool: ToolDef; value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; vars: Variable[] }) {
  const { t } = useTranslation('mod:automation-engine');
  const props = Object.entries(tool.inputSchema.properties ?? {}).filter(([k]) => k !== 'instanceId');
  const required = new Set(tool.inputSchema.required ?? []);
  const set = (k: string, v: unknown) => { const n = { ...value }; if (v === undefined) delete n[k]; else n[k] = v; onChange(n); };
  if (!props.length) return <p className="text-xs text-hud-muted">{t('builder.noArgs')}</p>;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {props.map(([k, def]: [string, SchemaProp]) => {
        const id = `arg-${tool.name}-${k}`;
        const cur = value[k];
        const isTpl = typeof cur === 'string' && cur.includes('{{');
        const options = def.enum ?? (def.type === 'boolean' ? [true, false] : undefined);
        return (
          <div key={k} className="flex flex-col gap-1">
            <label htmlFor={id} className="hud-label">{k}{required.has(k) ? ' *' : ''}</label>
            <div className="flex gap-1">
              {options && !isTpl ? (
                <select id={id} className={inputClass} value={show(cur)} onChange={(e) => set(k, coerce(def.type, e.target.value))}>
                  <option value="">—</option>{options.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
                </select>
              ) : (
                <input id={id} className={inputClass} value={show(cur)} placeholder={def.description ?? def.type ?? ''} onChange={(e) => set(k, coerce(def.type, e.target.value))} autoComplete="off" />
              )}
              <VarInsert vars={vars} label={t('builder.insertVarFor', { field: k })} onPick={(v) => set(k, `${show(cur)}${v}`)} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
