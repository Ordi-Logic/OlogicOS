import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { probeNode, useMasterNode } from '../auth/masterNode';

/** Bandeau : bascule en cours entre maîtres, maître secondaire actif, ou page servie par un maître en veille (relais). */
export function MasterBanner() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { info, switching } = useMasterNode();
  const [closed, setClosed] = useState<string | null>(null);
  useEffect(() => { void probeNode(); const id = setInterval(() => void probeNode(), switching ? 2000 : 60_000); return () => clearInterval(id); }, [switching]);
  const was = useRef(false);
  useEffect(() => { if (was.current && !switching) void qc.invalidateQueries(); was.current = switching; }, [switching, qc]);

  const kind = switching ? 'switching' : info?.active === 'secondary' ? 'secondaryActive' : info?.state === 'standby' ? 'relayed' : null;
  if (!kind || closed === kind) return null;
  const warn = kind !== 'relayed';
  return (
    <div role="status" data-testid="master-banner" className="pointer-events-none fixed inset-x-0 top-0 z-[8900] flex justify-center px-3 pt-[max(0.25rem,env(safe-area-inset-top))]">
      <div className={`hud-glass-strong flex items-center gap-2 rounded-md border px-3 py-1 text-xs ${warn ? 'border-hud-warn/60 text-hud-warn' : 'border-hud-border text-hud-muted'}`}>
        <span>{t(`masters.banner.${kind}`)}</span>
        {kind !== 'switching' && <button type="button" className="pointer-events-auto px-1" aria-label={t('common.close')} onClick={() => setClosed(kind)}>×</button>}
      </div>
    </div>
  );
}
