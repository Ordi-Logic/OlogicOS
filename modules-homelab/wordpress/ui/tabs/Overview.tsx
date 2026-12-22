import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { base, errText, post, useAction, type Snapshot, type TestResult } from '../useWordpress';

interface Props { instanceId: string; snapshot: Snapshot | null; canAct: boolean; onChanged: () => void }

function Tile({ label, value, tone, id }: { label: string; value: number | null | undefined; tone?: string; id: string }) {
  return (
    <div className="rounded border border-hud-border bg-hud-surface p-3" data-testid={`wp-tile-${id}`}>
      <div className="hud-label">{label}</div>
      <div className={`text-2xl tabular-nums ${tone ?? 'text-hud-primary'}`}>{value ?? '—'}</div>
    </div>
  );
}

export default function Overview({ instanceId, snapshot: s, canAct }: Props) {
  const { t } = useTranslation('mod:wordpress');
  const [result, setResult] = useState<TestResult | null>(null);
  const { run, busy } = useAction();
  const test = async () => { setResult(null); const r = await run(() => post<TestResult>(`${base(instanceId)}/test`)); if (r) setResult(r); };
  if (!s) return <p className="text-sm text-hud-muted">{t('loading')}</p>;
  return (
    <div className="flex flex-col gap-4">
      {s.site && (
        <div>
          <h3 className="text-hud-primary">{s.site.title || s.site.url}</h3>
          {s.site.description && <p className="text-sm text-hud-muted">{s.site.description}</p>}
        </div>)}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile id="posts" label={t('overview.posts')} value={s.counts.posts} />
        <Tile id="drafts" label={t('overview.drafts')} value={s.counts.drafts} />
        <Tile id="pending" label={t('overview.pendingComments')} value={s.counts.pendingComments} tone={s.counts.pendingComments ? 'text-hud-warn' : undefined} />
        <Tile id="plugins" label={t('overview.activePlugins')} value={s.counts.activePlugins} />
      </div>
      <p className="text-sm text-hud-muted">{t('overview.user')} : {s.me.user} · {t('overview.roles')} : {s.me.roles.join(', ') || '—'} · {t('overview.pages')} : {s.counts.pages ?? '—'}</p>
      {s.unavailable.length > 0 && <p className="text-sm text-hud-warn">{t('overview.unavailable', { sections: s.unavailable.map((u) => u.section).join(', ') })}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={busy || !canAct} onClick={() => void test()}>{busy ? t('overview.testing') : t('overview.test')}</Button>
        <span role="status" className={`text-sm ${result?.ok ? 'text-hud-ok' : 'text-hud-danger'}`} data-testid="wp-test-result">
          {result?.ok === true && t('overview.testOk', { user: result.user, roles: result.roles.join(', '), ms: result.latencyMs })}
          {result?.ok === false && t('overview.testFail', { reason: errText(t, result.error) })}
        </span>
      </div>
    </div>
  );
}
