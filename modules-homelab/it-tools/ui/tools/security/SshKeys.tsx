import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, Icon, inputClass, useAuthRole } from '@ologicos/sdk';
import { ErrorBox, Field, Note, Output, Segmented, useErrorText } from '../../components/common';
import { SaveToVault } from '../../components/SaveToVault';

interface Pair { privateKey: string; publicKey: string }

export default function SshKeys() {
  const { t } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const allowed = useAuthRole(['admin', 'operator']);
  const [algorithm, setAlgorithm] = useState<'ed25519' | 'rsa-4096'>('ed25519');
  const [comment, setComment] = useState('');
  const [pair, setPair] = useState<Pair | null>(null);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!allowed) return <Note>{t('workspace.restricted')}</Note>;

  const generate = async () => {
    setBusy(true); setError(''); setPair(null); setShow(false);
    try {
      setPair(await apiFetch<Pair>('/api/modules/it-tools/crypto/ssh-keygen', { method: 'POST', json: { algorithm, comment } }));
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <Note>{t('ssh.notice')}</Note>
      <Segmented label={t('ssh.algorithm')} value={algorithm} onChange={setAlgorithm} options={[{ value: 'ed25519', label: 'Ed25519' }, { value: 'rsa-4096', label: 'RSA-4096' }]} />
      <Field label={t('ssh.comment')}><input className={inputClass} value={comment} maxLength={100} placeholder="admin@homelab" onChange={(e) => setComment(e.target.value.replace(/[^A-Za-z0-9._@-]/g, ''))} /></Field>
      <div><Button variant="primary" disabled={busy} onClick={() => void generate()}><Icon name="key" size={14} />{t(busy ? 'common.loading' : 'ssh.generate')}</Button></div>
      <ErrorBox>{error}</ErrorBox>
      {pair && (
        <>
          <Output label={t('ssh.publicKey')} value={pair.publicKey} />
          {show ? <Output label={t('ssh.privateKey')} value={pair.privateKey} /> : <div><Button onClick={() => setShow(true)}>{t('ssh.reveal')}</Button></div>}
          <SaveToVault key={pair.publicKey} secret={{ type: 'ssh_key', ...pair }} />
        </>
      )}
    </div>
  );
}
