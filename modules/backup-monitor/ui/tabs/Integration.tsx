import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { MODULE } from '../useBackup';

/** Exemples prêts à copier. Le jeton n'est jamais affiché : placeholder à remplacer par l'utilisateur. */
export function examples(url: string) {
  const body = '{"assetId":"srv-01","assetName":"SRV-01","assetType":"host","status":"success","sizeBytes":1073741824,"durationSec":320}';
  return {
    curl: `curl -X POST '${url}' \\\n  -H 'Authorization: Bearer <TOKEN>' \\\n  -H 'Content-Type: application/json' \\\n  -d '${body}'`,
    powershell: `$body = @{ assetId='srv-01'; assetName='SRV-01'; assetType='host'; status='success'; sizeBytes=1073741824; durationSec=320 } | ConvertTo-Json\nInvoke-RestMethod -Method Post -Uri '${url}' -Headers @{ Authorization = 'Bearer <TOKEN>' } -ContentType 'application/json' -Body $body`,
    node: `await fetch('${url}', {\n  method: 'POST',\n  headers: { Authorization: 'Bearer <TOKEN>', 'Content-Type': 'application/json' },\n  body: JSON.stringify(${body}),\n});`,
  };
}

export default function Integration({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:backup-monitor');
  const url = `${window.location.origin}/api/modules/${MODULE}/ingest/${encodeURIComponent(instanceId)}`;
  const ex = examples(url);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (k: string, text: string) => { void navigator.clipboard?.writeText(text).then(() => { setCopied(k); setTimeout(() => setCopied(null), 1500); }); };
  return (
    <div className="flex flex-col gap-3" data-testid="backup-integration">
      <p className="text-sm text-hud-muted">{t('integration.intro')}</p>
      <div className="flex items-center gap-2"><span className="hud-label">{t('integration.url')}</span><code className="min-w-0 flex-1 truncate rounded border border-hud-border px-2 py-1 text-xs" data-testid="backup-ingest-url">{url}</code><Button onClick={() => copy('url', url)}>{copied === 'url' ? t('integration.copied') : t('integration.copy')}</Button></div>
      <div className="flex items-center gap-2"><span className="hud-label">{t('integration.token')}</span><code className="text-xs">********</code><span className="text-xs text-hud-muted">{t('integration.tokenHint')}</span></div>
      <p className="text-xs text-hud-muted">{t('integration.payload')}</p>
      {(['curl', 'powershell', 'node'] as const).map((k) => (
        <section key={k}>
          <div className="mb-1 flex items-center justify-between"><h4 className="text-sm text-hud-primary">{t(`integration.examples.${k}`)}</h4><Button onClick={() => copy(k, ex[k])}>{copied === k ? t('integration.copied') : t('integration.copy')}</Button></div>
          <pre className="overflow-auto rounded border border-hud-border bg-hud-surface p-2 text-xs">{ex[k]}</pre>
        </section>))}
    </div>
  );
}
