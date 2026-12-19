import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass, useAuthRole } from '@ologicos/sdk';
import { api, downloadExport, useLoad } from './api';
import { Paper, PrintPortal } from './Paper';
import PrinterFields, { DEFAULT_PRINT, usePrinterOptions } from './PrinterFields';
import type { ArchiveSummary, Doc, Lang, PrintDelivery, Template } from './types';

const W_MIN = 200, W_MAX = 640, W_KEY = 'rb-archives-list-width';
const clampW = (w: number) => Math.min(W_MAX, Math.max(W_MIN, Math.round(w)));
const name = (n: { fr: string; en: string } | undefined, lang: Lang) => (n ? n[lang] ?? n.en : '');

/** Archives & historique : liste filtrable + visionneuse fidèle au rendu papier + barre d'outils d'export. */
export default function Archives({ instanceId, templates, selectedId, onSelect }: { instanceId: string; templates: Template[]; selectedId: string | null; onSelect: (id: string | null) => void }) {
  const { t, i18n } = useTranslation('mod:report-builder');
  const lang: Lang = i18n.language?.startsWith('en') ? 'en' : 'fr';
  const canDelete = useAuthRole(['admin']);
  const canPrint = useAuthRole(['admin', 'operator']);
  const printers = usePrinterOptions(instanceId);
  const [printOpen, setPrintOpen] = useState(false);
  const [printOpts, setPrintOpts] = useState<PrintDelivery>(DEFAULT_PRINT);
  const [printMsg, setPrintMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [templateId, setTemplateId] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const list = useLoad(instanceId, (i) => api.archives(i, { templateId, from: from ? new Date(from).toISOString() : '', to: to ? new Date(`${to}T23:59:59`).toISOString() : '' }), [templateId, from, to]);
  const [listW, setListW] = useState(() => { const v = Number(window.localStorage.getItem(W_KEY)); return v ? clampW(v) : 288; });
  const dragRef = useRef<{ x: number; w: number } | null>(null);
  const resize = (w: number) => { const n = clampW(w); setListW(n); window.localStorage.setItem(W_KEY, String(n)); };
  const [doc, setDoc] = useState<Doc | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [csvSection, setCsvSection] = useState('');
  const dataBlocks = doc?.blocks.filter((b) => b.kind === 'data-table') ?? [];

  useEffect(() => { setPrintOpen(false); setPrintMsg(null); }, [selectedId]);
  useEffect(() => {
    if (!printOpts.printerInstanceId && printers.length) setPrintOpts((o) => ({ ...o, printerInstanceId: printers.find((p) => p.ready)?.instanceId ?? printers[0]!.instanceId }));
  }, [printers, printOpts.printerInstanceId]);
  useEffect(() => {
    setDoc(null); setError(false);
    if (!selectedId) return;
    let live = true;
    api.document(instanceId, selectedId, lang).then((d) => { if (live) setDoc(d); }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [instanceId, selectedId, lang]);

  const dl = async (f: 'pdf' | 'html' | 'md' | 'csv') => {
    if (!selectedId) return;
    setBusy(f); setError(false);
    const section = f === 'csv' ? (dataBlocks.find((b) => b.id === csvSection) ?? dataBlocks[0])?.id : undefined;
    try { await downloadExport(instanceId, selectedId, f, lang, section); } catch { setError(true); } finally { setBusy(null); }
  };
  const sendToPrinter = async () => {
    if (!selectedId || !printOpts.printerInstanceId) return;
    setBusy('print'); setPrintMsg(null);
    try {
      const r = await api.printArchive(instanceId, selectedId, { ...printOpts, lang });
      setPrintMsg(r.ok ? { ok: true, text: t('archives.printOk') } : { ok: false, text: t(`print.error.${r.code}`, { defaultValue: t('archives.printFail') }) });
    } catch (e) { const code = String((e as { body?: { code?: string } }).body?.code ?? ''); setPrintMsg({ ok: false, text: t(`print.error.${code}`, { defaultValue: t('archives.printFail') }) }); }
    finally { setBusy(null); void list.reload(); }
  };
  const remove = async () => {
    if (!selectedId || !window.confirm(t('archives.confirmDelete'))) return;
    await api.deleteArchive(instanceId, selectedId).catch(() => setError(true));
    onSelect(null); void list.reload();
  };
  const rows: ArchiveSummary[] = list.data ?? [];
  const tplName = (a: ArchiveSummary) => name(a.templateSnapshot?.name ?? templates.find((x) => x.id === a.templateId)?.name, lang) || a.templateId;

  return (
    <div className="grid h-full min-h-0 gap-3 md:grid-cols-[var(--rb-list-w)_1fr]" style={{ '--rb-list-w': `${listW}px` } as React.CSSProperties}>
      <div className="relative flex min-h-0 flex-col">
      <HudPanel title={t('archives.title')} className="min-h-0 flex-1 overflow-hidden [&>div]:overflow-x-hidden">
        <div className="flex min-w-0 flex-col gap-2 text-sm">
          <select className={`${inputClass} min-w-0`} value={templateId} onChange={(e) => setTemplateId(e.target.value)} aria-label={t('archives.filterTemplate')}>
            <option value="">{t('archives.allTemplates')}</option>
            {templates.map((x) => <option key={x.id} value={x.id}>{name(x.name, lang)}</option>)}
          </select>
          <div className="flex flex-wrap gap-2">
            <input type="date" className={`${inputClass} min-w-[9rem] flex-1`} value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t('archives.from')} />
            <input type="date" className={`${inputClass} min-w-[9rem] flex-1`} value={to} onChange={(e) => setTo(e.target.value)} aria-label={t('archives.to')} />
          </div>
          {list.error && <p className="text-hud-danger">{t('loadError')}</p>}
          {!list.error && list.data && !rows.length && <p className="text-hud-muted" data-testid="rb-no-archives">{t('archives.empty')}</p>}
          <ul className="flex flex-col gap-1">
            {rows.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => onSelect(a.id)} aria-current={a.id === selectedId}
                  className={`w-full rounded-md border px-2 py-1.5 text-left ${a.id === selectedId ? 'border-hud-accent bg-hud-surface-strong' : 'border-hud-border hover:border-hud-accent'}`}>
                  <span className="block truncate text-hud-primary">{tplName(a)}</span>
                  <span className="block text-xs text-hud-muted">{new Date(a.generatedAt).toLocaleString(lang)} · {t(`archives.trigger.${a.trigger}`)}</span>
                  {a.status === 'degraded' && <span className="text-xs text-hud-warn">{t('archives.degraded')}</span>}
                  {!!a.deliveries?.length && (
                    <span className={`block text-xs ${a.deliveries.every((d) => d.ok) ? 'text-hud-ok' : 'text-hud-warn'}`} data-testid="rb-delivery-badge">
                      {t('archives.deliveries', { ok: a.deliveries.filter((d) => d.ok).length, total: a.deliveries.length })}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </HudPanel>
      <div role="separator" aria-orientation="vertical" tabIndex={0} aria-label={t('archives.resize')} aria-valuemin={W_MIN} aria-valuemax={W_MAX} aria-valuenow={listW} data-testid="rb-list-resizer"
        className="absolute -right-2 top-0 hidden h-full w-2 cursor-col-resize touch-none rounded hover:bg-hud-accent focus-visible:bg-hud-accent md:block"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); dragRef.current = { x: e.clientX, w: listW }; }}
        onPointerMove={(e) => { if (dragRef.current) resize(dragRef.current.w + e.clientX - dragRef.current.x); }}
        onPointerUp={() => { dragRef.current = null; }}
        onDoubleClick={() => resize(288)}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); resize(listW - 16); } else if (e.key === 'ArrowRight') { e.preventDefault(); resize(listW + 16); } }} />
      </div>

      <HudPanel title={t('archives.viewer')} className="min-h-0 overflow-hidden"
        actions={selectedId && (
          <div className="flex flex-wrap gap-1" role="toolbar" aria-label={t('archives.toolbar')}>
            <Button onClick={() => window.print()} disabled={!doc}>{t('archives.print')}</Button>
            {canPrint && printers.length > 0 && <Button data-testid="rb-print-toggle" aria-expanded={printOpen} onClick={() => setPrintOpen((v) => !v)} disabled={!doc}>{t('archives.printNetwork')}</Button>}
            <Button onClick={() => dl('pdf')} disabled={!doc || busy !== null}>{busy === 'pdf' ? t('archives.exporting') : t('archives.pdf')}</Button>
            <Button onClick={() => dl('html')} disabled={!doc || busy !== null}>{t('archives.html')}</Button>
            <Button onClick={() => dl('md')} disabled={!doc || busy !== null}>{t('archives.md')}</Button>
            {dataBlocks.length > 1 && (
              <select className={`${inputClass} w-auto`} value={csvSection} onChange={(e) => setCsvSection(e.target.value)} aria-label={t('archives.csvSection')}>
                {dataBlocks.map((b) => <option key={b.id} value={b.id}>{b.n}. {b.title}</option>)}
              </select>)}
            {dataBlocks.length > 0 && <Button onClick={() => dl('csv')} disabled={busy !== null}>{t('archives.csv')}</Button>}
            {canDelete && <Button onClick={remove}>{t('archives.delete')}</Button>}
          </div>
        )}>
        <div className="h-full overflow-auto">
          {printOpen && selectedId && (
            <div className="mb-3 flex flex-col gap-2 rounded-md border border-hud-accent bg-hud-surface p-3" data-testid="rb-print-panel">
              <PrinterFields value={printOpts} printers={printers} onChange={setPrintOpts} />
              <div className="flex items-center gap-3">
                <Button variant="primary" data-testid="rb-print-send" onClick={() => void sendToPrinter()} disabled={busy !== null || !printOpts.printerInstanceId}>{busy === 'print' ? t('archives.printing') : t('archives.printSend')}</Button>
                {printMsg && <span role={printMsg.ok ? 'status' : 'alert'} className={`text-xs ${printMsg.ok ? 'text-hud-ok' : 'text-hud-danger'}`} data-testid="rb-print-msg">{printMsg.text}</span>}
              </div>
            </div>)}
          {error && <p className="text-hud-danger" role="alert">{t('archives.error')}</p>}
          {!selectedId && <p className="text-hud-muted">{t('archives.pick')}</p>}
          {selectedId && !doc && !error && <p className="text-hud-muted">{t('loading')}</p>}
          {doc && <><Paper doc={doc} /><PrintPortal doc={doc} /></>}
        </div>
      </HudPanel>
    </div>
  );
}
