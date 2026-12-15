import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, useUserEvents } from '@ologicos/sdk';
import { MODULE, errText, type DeployProgress } from '../useDocker';

/** Console HUD : progression du téléchargement (par couche) + étapes ; écoute `docker-manager.deploy-progress` (privé). */
export default function DeployConsole({ deployId, onFinished, onClose }: { deployId: string; onFinished: (p: DeployProgress) => void; onClose: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const [pct, setPct] = useState(0);
  const [layers, setLayers] = useState<NonNullable<DeployProgress['layers']>>([]);
  const [lines, setLines] = useState<string[]>([]);
  const [final, setFinal] = useState<DeployProgress | null>(null);
  useUserEvents(MODULE, (e) => {
    if (e.type !== 'docker-manager.deploy-progress') return;
    const p = e.payload as unknown as DeployProgress;
    if (p.deployId !== deployId) return;
    if (p.phase === 'pulling') { if (p.pct !== undefined) setPct(p.pct); if (p.layers) setLayers(p.layers); }
    if (p.phase === 'log') { setLines((l) => [...l.slice(-200), p.line ?? '']); return; }
    const who = p.service ?? p.network ?? p.volume ?? p.target;
    setLines((l) => [...l.slice(-200), `${t(`deploy.phase.${p.phase}`, { defaultValue: p.phase })}${who ? ` · ${who}` : ''}${p.code ? ` · ${errText(t, p.code)}` : ''}`]);
    if (p.phase === 'done' || (p.phase === 'error' && p.code)) { setFinal(p); onFinished(p); }
  });
  const failed = final && (final.phase === 'error' || final.ok === false);
  return (
    <div className="flex flex-col gap-3" data-testid="dm-console">
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t('deploy.pullProgress')} className="h-2 overflow-hidden rounded bg-hud-surface">
        <div className="h-full bg-hud-primary transition-all" style={{ width: `${pct}%` }} data-testid="dm-console-bar" />
      </div>
      {layers.length > 0 && <ul className="max-h-24 overflow-auto font-mono text-xs text-hud-muted" data-testid="dm-console-layers">{layers.map((l) => <li key={l.id}>{l.id} · {l.pct} %</li>)}</ul>}
      <pre className="h-56 overflow-auto rounded border border-hud-border bg-hud-bg p-2 font-mono text-xs text-hud-ok" data-testid="dm-console-log" aria-live="polite">{lines.join('\n') || t('deploy.waiting')}</pre>
      {final && <p role="status" data-testid="dm-console-final" className={failed ? 'text-hud-danger' : 'text-hud-ok'}>{failed ? t('deploy.failed') : t('deploy.success')}</p>}
      <Button type="button" data-testid="dm-console-close" onClick={onClose}>{final ? (failed ? t('deploy.back') : t('deploy.open')) : t('deploy.hide')}</Button>
    </div>
  );
}
