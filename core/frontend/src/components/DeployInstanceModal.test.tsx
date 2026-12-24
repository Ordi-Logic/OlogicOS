import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from '../i18n';
import { DeployInstanceModal } from './DeployInstanceModal';

const recipe = { docker: {}, native: {}, params: [
  { key: 'port', type: 'number' as const, label: { fr: 'Port publié', en: 'Published port' }, default: 5432, min: 1, max: 65535 },
  { key: 'eula', type: 'boolean' as const, required: true, label: { fr: 'EULA', en: 'EULA' }, consent: { fr: 'J\'accepte la licence', en: 'I accept the license' } },
] };
const calls: { url: string; method: string; body?: any }[] = [];
let state: Record<string, unknown> = {};

beforeEach(async () => {
  await i18n.changeLanguage('fr'); calls.length = 0;
  state = { id: 'd1', status: 'running', step: 'pull', percent: 30, code: null, instanceId: null, cleanable: false, log: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url).includes('/targets')) return new Response(JSON.stringify({ items: [{ kind: 'docker', instanceId: 'h1', name: 'Hôte A', host: '10.0.0.9', module: 'docker-manager' }, { kind: 'ssh', instanceId: 'l1', name: 'Linux B', host: '10.0.0.5', module: 'linux-host-monitor' }] }), { status: 200 });
    if (method === 'POST') return new Response(JSON.stringify({ deploymentId: 'd1' }), { status: 202 });
    return new Response(JSON.stringify(state), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());
const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DeployInstanceModal moduleId="pg" moduleName="PostgreSQL" recipe={recipe} visibility="shared" onClose={() => {}} onDone={() => {}} /></QueryClientProvider>);

describe('DeployInstanceModal', () => {
  it('exige confirmation et consentement, envoie la cible et les paramètres, puis suit la progression', async () => {
    wrap();
    const start = await screen.findByRole('button', { name: 'Déployer' });
    fireEvent.change(screen.getByLabelText('Nom de l\'instance'), { target: { value: 'prod-pg' } });
    await waitFor(() => expect(screen.getByRole('option', { name: /Hôte A/ })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Machine cible'), { target: { value: 'docker:h1' } });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Je confirme l\'installation du service sur cette machine.'));
    expect((start as HTMLButtonElement).disabled).toBe(true); // consentement manquant
    fireEvent.click(screen.getByLabelText('J\'accepte la licence'));
    expect((start as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(start);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/instances/deploy');
    expect(post.body).toMatchObject({ moduleId: 'pg', name: 'prod-pg', confirm: true, method: 'docker', target: { kind: 'docker', instanceId: 'h1' }, params: { port: 5432, eula: true } });
    expect(await screen.findByTestId('instance-deploy-state')).toBeTruthy();
    expect(screen.getByTestId('instance-deploy-state').textContent).toContain('Téléchargement de l\'image');
  });

  it('échec : code traduit et bouton de nettoyage', async () => {
    state = { ...state, status: 'failed', code: 'READY_TIMEOUT', cleanable: true, log: ['ligne'] };
    wrap();
    fireEvent.change(await screen.findByLabelText('Nom de l\'instance'), { target: { value: 'x' } });
    await waitFor(() => expect(screen.getByRole('option', { name: /Hôte A/ })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Machine cible'), { target: { value: 'docker:h1' } });
    fireEvent.click(screen.getByLabelText('Je confirme l\'installation du service sur cette machine.'));
    fireEvent.click(screen.getByLabelText('J\'accepte la licence'));
    fireEvent.click(screen.getByRole('button', { name: 'Déployer' }));
    expect(await screen.findByText(/Le service n'a pas répondu à temps/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Nettoyer/ })).toBeTruthy();
  });

  it('hôte Linux : choix Docker / natif proposé, méthode envoyée ; hôte Docker : pas de choix', async () => {
    wrap();
    fireEvent.change(await screen.findByLabelText('Nom de l\'instance'), { target: { value: 'maria' } });
    await waitFor(() => expect(screen.getByRole('option', { name: /Linux B/ })).toBeTruthy());
    expect(screen.queryByLabelText(/^Méthode d'installation/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Machine cible'), { target: { value: 'ssh:l1' } });
    fireEvent.change(screen.getByLabelText(/^Méthode d'installation/), { target: { value: 'native' } });
    fireEvent.click(screen.getByLabelText('Je confirme l\'installation du service sur cette machine.'));
    fireEvent.click(screen.getByLabelText('J\'accepte la licence'));
    fireEvent.click(screen.getByRole('button', { name: 'Déployer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ method: 'native', target: { kind: 'ssh', instanceId: 'l1' } });
  });

  it('déploiement terminé avec étape manuelle : la consigne est affichée', async () => {
    state = { ...state, status: 'completed', step: 'done', percent: 100, instanceId: 'i1', manual: { fr: 'Saisissez la clé API', en: 'Enter the API key' } };
    wrap();
    fireEvent.change(await screen.findByLabelText('Nom de l\'instance'), { target: { value: 'jf' } });
    await waitFor(() => expect(screen.getByRole('option', { name: /Hôte A/ })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Machine cible'), { target: { value: 'docker:h1' } });
    fireEvent.click(screen.getByLabelText('Je confirme l\'installation du service sur cette machine.'));
    fireEvent.click(screen.getByLabelText('J\'accepte la licence'));
    fireEvent.click(screen.getByRole('button', { name: 'Déployer' }));
    expect((await screen.findByTestId('instance-deploy-manual')).textContent).toBe('Saisissez la clé API');
  });
});

describe('DeployInstanceModal — nouveau LXC Proxmox', () => {
  it('propose les ressources, natif par défaut, et envoie la demande LXC', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (String(url).includes('/targets')) return new Response(JSON.stringify({ items: [{ kind: 'lxc', instanceId: 'px1', name: 'Cluster', host: 'pve.lan', module: 'proxmox-ve' }] }), { status: 200 });
      if (String(url).includes('/lxc/px1/options')) return new Response(JSON.stringify({ nodes: ['pve1'], node: 'pve1', nextid: 120, storages: { rootdir: [{ storage: 'local-lvm', availB: 1 }] }, bridges: ['vmbr0'], templates: ['local:vztmpl/debian-12.tar.zst'] }), { status: 200 });
      if (method === 'POST') return new Response(JSON.stringify({ deploymentId: 'd1' }), { status: 202 });
      return new Response(JSON.stringify(state), { status: 200 });
    }));
    wrap();
    fireEvent.change(await screen.findByLabelText('Nom de l\'instance'), { target: { value: 'maria' } });
    await waitFor(() => expect(screen.getByRole('option', { name: /Cluster/ })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Machine cible'), { target: { value: 'lxc:px1' } });
    await screen.findByTestId('instance-deploy-lxc');
    fireEvent.click(screen.getByLabelText('Je confirme l\'installation du service sur cette machine.'));
    fireEvent.click(screen.getByLabelText('J\'accepte la licence'));
    const start = screen.getByRole('button', { name: 'Déployer' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true); // mot de passe manquant
    fireEvent.change(screen.getByLabelText(/^Mot de passe root/), { target: { value: 'topsecret99' } });
    await waitFor(() => expect(start.disabled).toBe(false));
    fireEvent.click(start);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ method: 'native', target: { kind: 'lxc', instanceId: 'px1' }, lxc: { node: 'pve1', ostemplate: 'local:vztmpl/debian-12.tar.zst', storage: 'local-lvm', bridge: 'vmbr0', password: 'topsecret99', cores: 2, memory: 2048, diskGiB: 8 } });
  });
});
