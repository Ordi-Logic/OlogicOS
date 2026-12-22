import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, apiFetch, inputClass, useAuthRole, useInstances, useIsPocket, useOpenInstanceCreator, type Instance } from '@ologicos/sdk';
import { BoardGrid } from './ChartPanel';
import { Editor } from './Editor';
import { saveBoard, useBoard, useQueryData, type Zoom } from './api';
import { downloadCsv, downloadPng } from './export';
import { RANGES, type Range } from './types';

export interface WorkspaceProps { initialInstanceId?: string }

/** Valeur sentinelle de l'option « Nouveau tableau… » du sélecteur. */
const CREATE = '__create';

/** Studio : mode Visualisation (plein écran, zoom, exports) ou Éditeur (split-screen avec aperçu en direct). */
export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t, i18n } = useTranslation('mod:custom-charts');
  const { data: instances = [], refetch } = useInstances('custom-charts');
  const [instanceId, setInstanceId] = useState<string | undefined>(initialInstanceId);
  const canWrite = useAuthRole(['admin', 'operator']);
  const openCreator = useOpenInstanceCreator();
  const isAdmin = useAuthRole(['admin']);
  const pocket = useIsPocket();
  const canCreate = isAdmin && !pocket;
  const [editing, setEditing] = useState(false);
  const [range, setRange] = useState<Range | null>(null);
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!instanceId && instances[0]) setInstanceId(instances[0].id); }, [instances, instanceId]);
  const { data, error, setData } = useBoard(instanceId);
  const eff: Range = range ?? data?.config.defaultRange ?? '6h';
  const { result, error: qError } = useQueryData(instanceId, eff, { refreshSec: data?.config.refreshSec, zoom, enabled: !!data && !editing && data.board.charts.length > 0 });
  const inst = instances.find((i) => i.id === instanceId);
  const fileName = useMemo(() => `${(inst?.name ?? 'charts').replace(/[^\w.-]+/g, '_')}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`, [inst?.name]);

  const duplicate = async () => {
    if (!inst || !data) return;
    setBusy(true); setMsg(null);
    try {
      const created = await apiFetch<Instance>('/api/instances', { method: 'POST', json: { moduleId: 'custom-charts', name: `${inst.name} ${t('workspace.copySuffix')}`.slice(0, 80), config: inst.config } });
      await saveBoard(created.id, data.board);
      await refetch();
      setInstanceId(created.id);
    } catch { setMsg(t('workspace.duplicateError')); } finally { setBusy(false); }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto bg-hud-surface p-3 text-hud-text" data-testid="charts-workspace">
      <div className="flex flex-wrap items-center gap-2">
        <select className={`${inputClass} w-56 py-1`} value={instanceId ?? ''} onChange={(e) => { if (e.target.value === CREATE) return openCreator('custom-charts'); setInstanceId(e.target.value); setEditing(false); setZoom(null); }} aria-label={t('workspace.board')}>
          {!instances.length && <option value="">{t('workspace.noBoards')}</option>}
          {instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          {canCreate && <option value={CREATE}>{t('workspace.newBoard')}</option>}
        </select>
        {!editing && (
          <div className="flex overflow-hidden rounded-md border border-hud-border text-xs" role="group" aria-label={t('range.label')}>
            {RANGES.map((r) => <button key={r} type="button" aria-pressed={r === eff && !zoom} onClick={() => { setRange(r); setZoom(null); }}
              className={`px-2 py-1 ${r === eff && !zoom ? 'bg-hud-accent text-hud-accent-contrast' : 'text-hud-muted hover:text-hud-text'}`}>{t(`range.${r}`)}</button>)}
          </div>
        )}
        {zoom && <Button onClick={() => setZoom(null)}>{t('workspace.resetZoom')}</Button>}
        <span className="ml-auto flex items-center gap-2">
          {!editing && result && data && <>
            <Button onClick={() => downloadCsv(fileName, data.board, result)}>{t('workspace.exportCsv')}</Button>
            <Button onClick={() => boardRef.current && void downloadPng(fileName, boardRef.current)}>{t('workspace.exportPng')}</Button>
          </>}
          {canWrite && data && !editing && <>
            <Button onClick={() => void duplicate()} disabled={busy}>{t('workspace.duplicate')}</Button>
            <Button variant="primary" onClick={() => setEditing(true)}>{t('workspace.edit')}</Button>
          </>}
        </span>
      </div>
      {msg && <p className="text-xs text-hud-danger">{msg}</p>}
      {!instanceId ? <p className="text-sm text-hud-muted">{t('workspace.noBoardsHint')}</p>
        : error ? <p className="text-sm text-hud-danger">{t('loadError')}</p>
          : !data ? <p className="text-sm text-hud-muted">{t('loading')}</p>
            : editing ? <Editor key={instanceId} instanceId={instanceId} initial={data.board} refreshSec={data.config.refreshSec} lang={i18n.language}
              onSaved={(b) => setData({ ...data, board: b })} onClose={() => setEditing(false)} />
              : (
                <div ref={boardRef} className="min-h-0 flex-1">
                  {result?.partial && <p className="mb-1 text-xs text-hud-warn" data-testid="partial">{t('widget.partialHint')}</p>}
                  {qError && <p className="mb-1 text-xs text-hud-danger">{t('loadError')}</p>}
                  {data.board.charts.length
                    ? <BoardGrid board={data.board} result={result} hover={hover} onHover={setHover} onZoom={(from, to) => setZoom({ from, to })} lang={i18n.language} />
                    : <p className="text-sm text-hud-muted" data-testid="charts-empty">{t('widget.empty')}</p>}
                </div>
              )}
    </div>
  );
}
