import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, IconButton } from '@ologicos/sdk';
import { base, ctrBase, errText, post, useAction, type DeployProgress, type Net } from '../useDocker';
import ContainerForm, { EMPTY_CONTAINER, toBody, type ContainerState } from '../deploy/ContainerForm';
import ComposeForm, { composeBody, type ComposeState, type RepoLink } from '../deploy/ComposeForm';
import DeployConsole from '../deploy/DeployConsole';

interface Editable {
  id: string; name: string; savedStack: string | null; composeProject?: string | null; elevated?: boolean;
  image: string; restartPolicy: string; networkMode: string;
  ports: { hostPort: number | string; containerPort: number | string; protocol: 'tcp' | 'udp'; hostIp: string }[];
  volumes: ContainerState['volumes']; env: ContainerState['env']; memoryLimitMb: number | null; cpuLimit: number | null;
}
interface SavedStack { stackName: string; composeYaml: string; repository?: RepoLink | null; env: { key: string; value: string; isSecret: boolean }[] }
type Loaded = { kind: 'container'; info: Editable; form: ContainerState } | { kind: 'stack'; form: ComposeState };

const containerState = (c: Editable): ContainerState => ({
  ...EMPTY_CONTAINER, name: c.name, image: c.image, pullPolicy: 'if-not-present', restartPolicy: c.restartPolicy, networkMode: c.networkMode,
  ports: c.ports.map((p) => ({ ...p, hostPort: String(p.hostPort), containerPort: String(p.containerPort) })),
  volumes: c.volumes, env: c.env,
  memoryLimitMb: c.memoryLimitMb === null ? '' : String(c.memoryLimitMb), cpuLimit: c.cpuLimit === null ? '' : String(c.cpuLimit),
});

/** Tiroir « Modifier » : formulaire du conteneur, ou Compose enregistré s'il appartient à une stack OlogicOS. */
export default function EditDrawer({ instanceId, containerId, networks, onClose }: { instanceId: string; containerId: string; networks: Net[]; onClose: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const [data, setData] = useState<Loaded | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [deployId, setDeployId] = useState<string | null>(null);
  const [result, setResult] = useState<DeployProgress | null>(null);
  const act = useAction();

  useEffect(() => {
    let off = false;
    (async () => {
      const info = await apiFetch<Editable>(`${ctrBase(instanceId, containerId)}/config`);
      if (!info.savedStack) return { kind: 'container', info, form: containerState(info) } as Loaded;
      const s = await apiFetch<SavedStack>(`${base(instanceId)}/stacks/saved/${encodeURIComponent(info.savedStack)}`);
      return { kind: 'stack', form: { stackName: s.stackName, yaml: s.composeYaml, envText: s.env.map((e) => `${e.key}=${e.value}`).join('\n'), secrets: s.env.filter((e) => e.isSecret).map((e) => e.key), repository: s.repository ?? null } } as Loaded;
    })().then((d) => { if (!off) setData(d); }).catch((e: { message?: string }) => { if (!off) setLoadErr(e.message ?? 'error'); });
    return () => { off = true; };
  }, [instanceId, containerId]);

  const start = (url: string, body: unknown) => void act.run(() => post<{ deployId: string }>(url, body)).then((r) => { if (r) { setResult(null); setDeployId(r.deployId); } });
  const title = data?.kind === 'stack' ? data.form.stackName : data?.info.name ?? '…';
  const hint = 'text-xs text-hud-muted';
  const warn = 'rounded border border-hud-warn px-3 py-2 text-xs text-hud-warn';
  return (
    <aside role="dialog" aria-modal="true" aria-label={t('edit.title', { name: title })} data-testid="dm-edit-drawer" className="absolute inset-y-0 right-0 z-40 flex w-full max-w-2xl flex-col bg-hud-surface-strong backdrop-blur-md border-l border-hud-border shadow-hud-window">
      <header className="flex items-center justify-between gap-2 border-b border-hud-border px-4 py-2">
        <h3 className="truncate text-hud-primary">{t('edit.title', { name: title })}</h3>
        <IconButton icon="x" label={t('edit.close')} onClick={onClose} data-testid="dm-edit-close" />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
        {loadErr && <p role="alert" className="text-sm text-hud-danger" data-testid="dm-edit-error">{errText(t, loadErr)}</p>}
        {!data && !loadErr && <p className="text-sm text-hud-muted">{t('loading')}</p>}
        {deployId ? (
          <DeployConsole deployId={deployId} onFinished={setResult} onClose={() => (result?.phase === 'error' ? setDeployId(null) : onClose())} />
        ) : data?.kind === 'container' ? (
          <>
            <p className={hint}>{t('edit.containerHint')} {t('edit.secretHint')}</p>
            {data.info.composeProject && <p className={warn}>{t('edit.composeWarn', { name: data.info.composeProject })}</p>}
            {data.info.elevated && <p className={warn}>{t('edit.elevatedWarn')}</p>}
            <ContainerForm editing instanceId={instanceId} value={data.form} onChange={(form) => setData({ ...data, form })} networks={networks} busy={act.busy} error={act.error}
              onDeploy={() => start(`${ctrBase(instanceId, containerId)}/update`, toBody(data.form))} />
          </>
        ) : data?.kind === 'stack' ? (
          <>
            <p className={hint}>{t('edit.stackHint', { name: data.form.stackName })} {t('edit.secretHint')}</p>
            {data.form.repository && (
              <Button variant="primary" data-testid="dm-edit-redeploy" disabled={act.busy} onClick={() => start(`${base(instanceId)}/stacks/saved/${encodeURIComponent(data.form.stackName)}/redeploy`, {})}>{t('deploy.repository.redeploy')}</Button>)}
            <ComposeForm editing instanceId={instanceId} value={data.form} onChange={(form) => setData({ ...data, form })} busy={act.busy} error={act.error}
              onDeploy={() => start(`${base(instanceId)}/stacks/deploy`, composeBody(data.form))} />
          </>
        ) : null}
      </div>
    </aside>
  );
}
