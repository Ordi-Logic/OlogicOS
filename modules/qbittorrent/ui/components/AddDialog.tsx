import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, inputClass } from '@ologicos/sdk';
import Dialog from './Dialog';
import { base, post, readBase64, type Snapshot } from '../useQbit';

const MAX_FILE = 1024 * 1024;

export default function AddDialog({ instanceId, categories, onClose, onDone }: {
  instanceId: string; categories: string[]; onClose: () => void; onDone: (s: Snapshot | null) => void;
}) {
  const { t } = useTranslation('mod:qbittorrent');
  const [urls, setUrls] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [category, setCategory] = useState('');
  const [tags, setTags] = useState('');
  const [savePath, setSavePath] = useState('');
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tooBig = files.some((f) => f.size > MAX_FILE) || files.length > 5;
  const empty = !urls.trim() && files.length === 0;

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const encoded = await Promise.all(files.map(async (f) => ({ name: f.name, dataBase64: await readBase64(f) })));
      const r = await post<{ snapshot: Snapshot | null }>(`${base(instanceId)}/torrents/add`, {
        ...(urls.trim() ? { urls } : {}), ...(encoded.length ? { files: encoded } : {}),
        ...(category.trim() ? { category: category.trim() } : {}), ...(tags.trim() ? { tags: tags.split(',').map((x) => x.trim()).filter(Boolean) } : {}),
        ...(savePath.trim() ? { savePath: savePath.trim() } : {}), paused,
      });
      onDone(r.snapshot ?? null); onClose();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); setBusy(false); }
  };

  return (
    <Dialog title={t('add.title')} onClose={onClose} wide>
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1"><span className="hud-label">{t('add.urls')}</span>
          <textarea className={`${inputClass} h-24 font-mono text-xs`} value={urls} onChange={(e) => setUrls(e.target.value)} placeholder={t('add.urlsHint')} />
        </label>
        <label className="flex flex-col gap-1"><span className="hud-label">{t('add.files')}</span>
          <input type="file" accept=".torrent,application/x-bittorrent" multiple data-testid="qbit-add-files" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
          {tooBig && <span className="text-xs text-hud-danger">{t('add.filesTooBig')}</span>}
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1"><span className="hud-label">{t('add.category')}</span>
            <input className={inputClass} list="qbit-categories" value={category} onChange={(e) => setCategory(e.target.value)} />
            <datalist id="qbit-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </label>
          <label className="flex flex-col gap-1"><span className="hud-label">{t('add.tags')}</span>
            <input className={inputClass} value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t('add.tagsHint')} />
          </label>
        </div>
        <label className="flex flex-col gap-1"><span className="hud-label">{t('add.savePath')}</span>
          <input className={inputClass} value={savePath} onChange={(e) => setSavePath(e.target.value)} placeholder="/downloads" />
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />{t('add.paused')}</label>
        {error && <p role="alert" className="text-hud-danger">{t(`errors.${error}`, { defaultValue: error })}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy || empty || tooBig} onClick={() => void submit()}>{t('add.submit')}</Button>
        </div>
      </div>
    </Dialog>
  );
}
