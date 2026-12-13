import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import { Notice } from './shared';

interface Row { id: string; ts: string; action: string; outcome: 'success' | 'failure'; actorEmail: string | null; targetType: string | null; targetId: string | null; ip: string | null; meta: Record<string, unknown> }
const PAGE = 50;
const GROUPS = ['', 'auth', 'users', 'settings'] as const;

export default function AuditSection() {
  const { t, i18n } = useTranslation();
  const [group, setGroup] = useState<(typeof GROUPS)[number]>('');
  const q = useInfiniteQuery({
    queryKey: ['system-audit', group],
    initialPageParam: '' as string,
    queryFn: ({ pageParam }) => apiFetch<Row[]>(`/api/system/audit?limit=${PAGE}${group ? `&action=${group}` : ''}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].ts : undefined),
  });
  const rows = q.data?.pages.flat() ?? [];
  const detail = (r: Row) => {
    const m = r.meta;
    const parts = [m.email, m.role, Array.isArray(m.fields) ? (m.fields as string[]).join(', ') : null, m.section, m.reason].filter(Boolean);
    return parts.join(' · ');
  };
  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-xs text-hud-muted">{t('system.audit.intro')}</p>
        <select aria-label={t('system.audit.filter')} className={`${inputClass} !w-auto`} value={group} onChange={(e) => setGroup(e.target.value as (typeof GROUPS)[number])}>
          {GROUPS.map((g) => <option key={g} value={g}>{t(`system.audit.groups.${g || 'all'}`)}</option>)}
        </select>
      </div>
      {q.isError ? <Notice kind="error">{t('system.errors.generic')}</Notice> : q.isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p> : rows.length === 0 ? <p className="text-sm text-hud-muted">{t('system.audit.empty')}</p> : (
        <table className="w-full text-xs">
          <thead><tr className="hud-label text-left">{['time', 'actor', 'action', 'detail', 'ip'].map((c) => <th key={c} className="px-2 py-1.5 font-normal first:pl-0">{t(`system.audit.col.${c}`)}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-hud-border/60 align-top">
                <td className="whitespace-nowrap py-1.5 pr-2">{new Date(r.ts).toLocaleString(i18n.language)}</td>
                <td className="px-2">{r.actorEmail ?? '—'}</td>
                <td className="px-2"><span className={r.outcome === 'failure' ? 'text-hud-danger' : ''}>{t(`system.audit.actions.${r.action.replaceAll('.', '_')}`, { defaultValue: r.action })}</span></td>
                <td className="px-2 text-hud-muted">{detail(r)}</td>
                <td className="px-2 font-mono text-hud-muted">{r.ip ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.hasNextPage && <div className="mt-3 text-center"><Button disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('system.audit.more')}</Button></div>}
    </div>
  );
}
