import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { base, del, errText, POST_STATUSES, post, put, useAction, useResource, type Comment, type Paged, type Post } from '../useWordpress';

interface Props { instanceId: string; canAct: boolean; onChanged: () => void }

export default function Content({ instanceId, canAct, onChanged }: Props) {
  const { t, i18n } = useTranslation('mod:wordpress');
  const [status, setStatus] = useState<string>('any');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const qs = new URLSearchParams({ status, page: String(page), per_page: '10', ...(query ? { search: query } : {}) });
  const posts = useResource<Paged<Post>>(`${base(instanceId)}/posts?${qs}`);
  const comments = useResource<Paged<Comment>>(`${base(instanceId)}/comments?status=hold&per_page=20`);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const p = await run(() => post<Post>(`${base(instanceId)}/posts`, { title: title.trim(), content, status: 'draft' }));
    if (p) { setNotice(t('content.created', { title: p.title || t('content.untitled') })); setTitle(''); setContent(''); posts.reload(); onChanged(); }
  };
  const trash = async (p: Post) => {
    if (!window.confirm(t('content.confirmTrash', { title: p.title || t('content.untitled') }))) return;
    if (await run(() => del(`${base(instanceId)}/posts/${p.id}`))) { posts.reload(); onChanged(); }
  };
  const moderate = async (c: Comment, next: 'approve' | 'trash') => {
    if (await run(() => put(`${base(instanceId)}/comments/${c.id}`, { status: next }))) { comments.reload(); onChanged(); }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="flex flex-col gap-3" aria-label={t('content.posts')}>
        <h3 className="text-hud-primary">{t('content.posts')}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={t('content.filterStatus')} className={inputClass} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            {POST_STATUSES.map((s) => <option key={s} value={s}>{t(`content.status.${s}`)}</option>)}
          </select>
          <input aria-label={t('content.search')} className={inputClass} value={search} placeholder={t('content.searchPlaceholder')} onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { setQuery(search.trim()); setPage(1); } }} />
        </div>
        {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
        {posts.data === null ? <p className="text-sm text-hud-muted">{t('loading')}</p>
          : posts.data === undefined ? <p role="alert" className="text-sm text-hud-danger">{errText(t, posts.error)}</p>
          : posts.data.items.length === 0 ? <p className="text-sm text-hud-muted">{t('content.noPosts')}</p> : (
            <ul className="divide-y divide-hud-border/50" data-testid="wp-posts">
              {posts.data.items.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="min-w-0">
                    <span className="block truncate text-sm">{p.title || t('content.untitled')}</span>
                    <span className="text-xs text-hud-muted">{p.date ? new Date(p.date).toLocaleDateString(i18n.language) : '—'}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={`text-xs ${p.status === 'publish' ? 'text-hud-ok' : 'text-hud-warn'}`}>{t(`content.status.${p.status}`, { defaultValue: p.status })}</span>
                    {canAct && p.status !== 'trash' && <Button disabled={busy} onClick={() => void trash(p)}>{t('content.trash')}</Button>}
                  </span>
                </li>))}
            </ul>)}
        {posts.data && posts.data.totalPages > 1 && (
          <div className="flex items-center gap-2 text-sm">
            <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('content.prev')}</Button>
            <span className="text-hud-muted">{t('content.page', { page, pages: posts.data.totalPages })}</span>
            <Button disabled={page >= posts.data.totalPages} onClick={() => setPage(page + 1)}>{t('content.next')}</Button>
          </div>)}
        {canAct && (
          <form onSubmit={(e) => void create(e)} className="flex flex-col gap-2 rounded border border-hud-border p-3" data-testid="wp-quick-draft">
            <h4 className="hud-label">{t('content.quickDraft')}</h4>
            <input aria-label={t('content.titleLabel')} className={inputClass} value={title} placeholder={t('content.titleLabel')} onChange={(e) => setTitle(e.target.value)} />
            <textarea aria-label={t('content.contentLabel')} className={inputClass} rows={4} value={content} placeholder={t('content.contentLabel')} onChange={(e) => setContent(e.target.value)} />
            <div className="flex items-center gap-3">
              <Button type="submit" variant="primary" disabled={busy || !title.trim()}>{busy ? t('content.creating') : t('content.createDraft')}</Button>
              {notice && <span role="status" className="text-sm text-hud-ok">{notice}</span>}
            </div>
          </form>)}
      </section>

      <section className="flex flex-col gap-3" aria-label={t('content.comments')}>
        <h3 className="text-hud-primary">{t('content.comments')}{comments.data ? ` (${comments.data.total})` : ''}</h3>
        {comments.data === null ? <p className="text-sm text-hud-muted">{t('loading')}</p>
          : comments.data === undefined ? <p role="alert" className="text-sm text-hud-danger">{errText(t, comments.error)}</p>
          : comments.data.items.length === 0 ? <p className="text-sm text-hud-muted">{t('content.noComments')}</p> : (
            <ul className="flex flex-col gap-2" data-testid="wp-comments">
              {comments.data.items.map((c) => (
                <li key={c.id} className="rounded border border-hud-border bg-hud-surface p-2">
                  <p className="text-xs text-hud-muted">{t('content.by', { author: c.author || '—' })}{c.date ? ` · ${new Date(c.date).toLocaleDateString(i18n.language)}` : ''}</p>
                  <p className="text-sm">{c.excerpt}</p>
                  {canAct && (
                    <div className="mt-2 flex gap-2">
                      <Button variant="primary" disabled={busy} onClick={() => void moderate(c, 'approve')}>{t('content.approve')}</Button>
                      <Button disabled={busy} onClick={() => void moderate(c, 'trash')}>{t('content.trashComment')}</Button>
                    </div>)}
                </li>))}
            </ul>)}
      </section>
    </div>
  );
}
