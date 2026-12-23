import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { errText, type Operation } from './api';

export default function OpOutput({ op }: { op: Operation | null }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => { if (pre.current) pre.current.scrollTop = pre.current.scrollHeight; }, [op?.log]);
  if (!op) return null;
  const tone = op.status === 'ok' ? 'text-hud-ok' : op.status === 'failed' ? 'text-hud-danger' : 'text-hud-primary';
  return (
    <div className="flex flex-col gap-1" data-testid="pm-op">
      <p role="status" className={`text-sm ${tone}`}>{t(`op.${op.status}`)}{op.status === 'running' && op.step ? ` · ${op.step}` : ''}{op.code ? ` · ${errText(t, op.code)}` : ''}</p>
      <pre ref={pre} className="max-h-64 overflow-auto whitespace-pre-wrap rounded border border-hud-border p-2 font-mono text-xs">{op.log}</pre>
    </div>
  );
}
