import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getI18n } from 'react-i18next';
import { hasIcon } from '../../../core/frontend/src/components/Icon';
import builtin from '../backend/recipes/builtin.json';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import manifest from '../module.json';
import type { AppDetail, Deployment, LinkableModule, Recipe, Target } from './api';
import { filterApps, methodsFor, NO_FILTER, paramsFor } from './api';
import { exportDoc, guessMap, ICONS, importDoc, missingEnv, renameKey, stepOf, toDoc } from './editor/model';

const apiFetch = vi.fn(); const create = vi.fn(); let ROLE = 'admin'; let handoff: ((h: { app?: string }) => void) | null = null;
let MODULES: unknown[] = [];
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a), useAuthRole: (r: string[]) => r.includes(ROLE), useOpenWorkspace: () => vi.fn(), useModules: () => ({ data: MODULES }),
  useOpenInstanceCreator: () => create, useOpenInstanceEditor: () => vi.fn(), useWorkspaceHandoff: (_m: string, fn: typeof handoff) => { handoff = fn; }, useWorkspaceCloseGuard: () => {},
}));
const { default: Workspace } = await import('./Workspace');
const { default: Widget } = await import('./Widget');

const T = (s: string) => ({ fr: s, en: s });
const port = { key: 'port', type: 'number' as const, label: T('Port web'), default: 8080, min: 1, max: 65535 };
const dockerRecipe: Recipe = { docker: { image: 'plex', tag: 'latest', ports: [{ container: 32400, key: 'port' }] }, params: [port] };
const app = (id: string, o: Partial<AppDetail> = {}): AppDetail => ({
  id, source: 'module', appId: id.split(':')[1]!, moduleId: id.split(':')[1]!, name: T(`App ${id.split(':')[1]}`), description: T('desc'), icon: 'box', category: 'media', status: 'published', rev: null, methods: ['docker'],
  platforms: { docker: true, linux: true, lxc: true, windows: false }, moduleLoaded: true, moduleAllowed: true, manageable: true, requiresDockerSocket: false, recipe: dockerRecipe, ...o,
});
const multi: Recipe = { docker: { image: 'mongo', tag: '{{param.version}}', ports: [{ container: 27017, key: 'port' }] }, native: { apt: { packages: ['mongo'] }, setup: ['echo {{param.port}}'] }, windows: { setup: ['x'], openPorts: ['port'] }, instanceMap: { instanceName: '{{name}}' },
  params: [port, { key: 'version', type: 'select', label: T('Version'), options: ['7', '8'], default: '8' }, { key: 'eula', type: 'boolean', label: T('EULA'), consent: { fr: 'J\'accepte la licence', en: 'I accept' }, required: true }] };
const APPS = [app('module:plex', { moduleLoaded: false, manageable: false }), app('module:mongo', { recipe: multi, methods: ['docker', 'native', 'windows'], platforms: { docker: true, linux: true, lxc: true, windows: true }, category: 'database' }), app('builtin:redis', { source: 'builtin', moduleId: null, moduleLoaded: false, manageable: false })];
let list: AppDetail[] = APPS;
let targets: Target[] = [];
const run = (o: Partial<Deployment> = {}): Deployment => ({ id: 'd1', appId: 'plex', recipeId: 'module:plex', appName: T('App plex'), name: 'tv', kind: 'docker', target: 'dock', method: 'docker', status: 'completed', step: 'done', percent: 100, code: null, managed: false, instanceId: null, moduleId: 'plex', access: 'http://10.0.0.9:32400', vault: [], warning: null, manual: null, cleanable: false, at: '2026-01-05T10:00:00Z', log: ['fin'], ...o });
let RUN = run();
const LINK: LinkableModule[] = [{ moduleId: 'gitea', name: T('Gitea'), icon: 'box', singleton: false, fields: [
  { key: 'instanceName', type: 'string', required: true, secret: false, default: null, options: null, label: null }, { key: 'baseUrl', type: 'url', required: true, secret: false, default: null, options: null, label: null },
  { key: 'token', type: 'secret', required: true, secret: true, default: null, options: null, label: null }] }];
let validation = { ok: true, errors: [] as object[], warnings: [] as object[], preview: { docker: 'docker run <password>' } as object | null };
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Workspace /></QueryClientProvider>);
const posts = (suffix: string, method = 'POST') => apiFetch.mock.calls.filter(([u, o]) => String(u).endsWith(suffix) && o?.method === method).map(([, o]) => o.json);
const card = async (id: string) => within(await screen.findByTestId(`app-${id}`));

beforeAll(async () => { const i = getI18n(); i.addResourceBundle('fr', 'mod:app-catalog', fr, true, true); i.addResourceBundle('en', 'mod:app-catalog', en, true, true); await i.changeLanguage('fr'); });
beforeEach(() => {
  ROLE = 'admin'; list = APPS; RUN = run(); MODULES = []; create.mockReset(); vi.stubGlobal('confirm', () => true);
  targets = [{ kind: 'docker', instanceId: 'h1', name: 'Hôte A', host: '10.0.0.9', module: 'docker-manager' }, { kind: 'ssh', instanceId: 'l1', name: 'Linux B', host: null, module: 'x' }, { kind: 'lxc', instanceId: 'px1', name: 'Cluster', host: null, module: 'p' }, { kind: 'windows', instanceId: 'w1', name: 'Win', host: null, module: 'w' }];
  validation = { ok: true, errors: [], warnings: [], preview: { docker: 'docker run <password>' } };
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (u: string, o?: { method?: string; json?: Record<string, unknown> }) => {
    const p = decodeURIComponent(u.replace('/api/modules/app-catalog', ''));
    if (p === '/recipes/validate') return validation;
    if (p.endsWith('/duplicate')) { const e = app('custom:c1', { source: 'custom', status: 'draft', rev: 1, recipe: dockerRecipe, name: T('Copie') }); list = [...APPS, e]; return e; }
    if (p === '/recipes' && o?.method === 'POST') { const e = { ...app('custom:n1', { source: 'custom', rev: 1 }), ...o.json } as AppDetail; list = [...APPS, e]; return e; }
    if (o?.method === 'PUT') return { ...list.find((a) => p.endsWith(a.id)), ...o.json, rev: 2 };
    if (p === '/recipes') return { items: list };
    if (p.startsWith('/recipes/')) return list.find((a) => p.endsWith(a.id));
    if (p.startsWith('/targets')) return { items: targets };
    if (p.startsWith('/lxc/')) return { nodes: ['pve1'], node: 'pve1', storages: { rootdir: [{ storage: 'local-lvm' }] }, bridges: ['vmbr0'], templates: ['debian-12'] };
    if (p === '/modules') return { items: LINK };
    if (p === '/deployments' && o?.method === 'POST') return { deploymentId: 'd1' };
    if (p === '/deployments') return { items: [RUN] };
    return RUN;
  });
});
const pickTarget = async (v: string) => { await screen.findByRole('option', { name: /Hôte A/ }); fireEvent.change(screen.getByLabelText('Machine cible'), { target: { value: v } }); };
const startButton = () => within(screen.getByRole('dialog')).getByRole('button', { name: 'Déployer' }) as HTMLButtonElement;

describe('app-catalog : catalogue', () => {
  it('cartes : plateformes, module absent signalé, filtres ; un lecteur ne peut rien lancer', async () => {
    ROLE = 'viewer'; show();
    const plex = await card('module:plex');
    expect(plex.getByText('Non gérée par OlogicOS : module non installé')).toBeInTheDocument(); expect(plex.queryByText('Windows')).toBeNull();
    expect((await card('module:mongo')).getByText('Windows')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Déployer' })).toBeNull(); expect(screen.getAllByRole('tab')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Plateforme'), { target: { value: 'windows' } });
    expect(screen.queryByTestId('app-module:plex')).toBeNull();
    expect(filterApps(APPS, { ...NO_FILTER, query: 'REDÎS' }).map((a) => a.id)).toEqual(['builtin:redis']);
  });
  it('ouvert depuis un module : ses recettes seulement, puis tout afficher', async () => {
    show(); await screen.findByTestId('app-module:plex');
    const { act } = await import('@testing-library/react'); act(() => handoff!({ app: 'mongo' }));
    expect(screen.queryByTestId('app-module:plex')).toBeNull(); expect(screen.getByText('Applications liées à App mongo')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tout afficher' })); expect(screen.getByTestId('app-module:plex')).toBeInTheDocument();
  });
  it('méthodes par machine et paramètres utiles à la méthode', () => {
    expect(methodsFor('ssh', ['docker', 'native', 'windows'])).toEqual(['docker', 'native']); expect(methodsFor('lxc', ['docker', 'native'])[0]).toBe('native'); expect(methodsFor('windows', ['docker'])).toEqual([]);
    expect(paramsFor(multi, 'windows').map((p) => p.key)).toEqual(['port', 'eula']); expect(paramsFor(multi, 'docker').map((p) => p.key)).toEqual(['port', 'version', 'eula']);
  });
});

describe('app-catalog : déploiement', () => {
  it('module absent : ajout d\'instance impossible et expliqué, déploiement possible, adresse affichée', async () => {
    show(); fireEvent.click((await card('module:plex')).getByRole('button', { name: 'Déployer' }));
    fireEvent.change(await screen.findByLabelText('Nom de l\'application'), { target: { value: 'tv' } });
    await pickTarget('docker:h1');
    const manage = screen.getByRole('checkbox', { name: /Ajouter l'instance à OlogicOS/ }) as HTMLInputElement;
    expect([manage.checked, manage.disabled]).toEqual([false, true]); expect(screen.getByText(/OlogicOS ne pourra pas l'administrer/)).toBeInTheDocument();
    expect(startButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Je confirme l\'installation sur Hôte A.' })); fireEvent.click(startButton());
    await waitFor(() => expect(posts('/deployments')).toHaveLength(1));
    expect(posts('/deployments')[0]).toEqual({ recipeId: 'module:plex', rev: null, name: 'tv', confirm: true, method: 'docker', params: { port: 8080 }, createInstance: false, target: { kind: 'docker', instanceId: 'h1' } });
    expect(await screen.findByRole('link', { name: 'http://10.0.0.9:32400' })).toHaveAttribute('rel', 'noreferrer noopener'); expect(screen.getByTestId('deploy-state')).toHaveTextContent('n\'est pas gérée');
  });
  it('module présent : instance ajoutée par défaut, choix de méthode, consentement exigé', async () => {
    show(); fireEvent.click((await card('module:mongo')).getByRole('button', { name: 'Déployer' }));
    fireEvent.change(await screen.findByLabelText('Nom de l\'application'), { target: { value: 'db' } });
    await pickTarget('ssh:l1');
    fireEvent.change(screen.getByLabelText(/^Méthode d'installation/), { target: { value: 'native' } }); expect(screen.queryByLabelText('Version')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /Je confirme/ })); expect(startButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'J\'accepte la licence' })); fireEvent.click(startButton());
    await waitFor(() => expect(posts('/deployments')[0]).toMatchObject({ method: 'native', createInstance: true, visibility: 'shared', params: { port: 8080, eula: true } }));
  });
  it('nouveau LXC : ressources présélectionnées, mot de passe root exigé', async () => {
    show(); fireEvent.click((await card('module:plex')).getByRole('button', { name: 'Déployer' }));
    fireEvent.change(await screen.findByLabelText('Nom de l\'application'), { target: { value: 'tv' } });
    await pickTarget('lxc:px1'); await screen.findByTestId('deploy-lxc'); fireEvent.click(screen.getByRole('checkbox', { name: /Je confirme/ }));
    expect(startButton().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^Mot de passe root/), { target: { value: 'topsecret99' } }); await waitFor(() => expect(startButton().disabled).toBe(false)); fireEvent.click(startButton());
    await waitFor(() => expect(posts('/deployments')[0]).toMatchObject({ target: { kind: 'lxc' }, lxc: { node: 'pve1', ostemplate: 'debian-12', storage: 'local-lvm', bridge: 'vmbr0', password: 'topsecret99', cores: 2, memory: 2048, diskGiB: 8 } }));
  });
  it('aucune machine : propose d\'ajouter une instance du bon type de module', async () => {
    targets = []; const m = (id: string, federation: object) => ({ id, status: 'loaded', manifest: { id, name: id, federation } });
    MODULES = [m('hote-docker', { docker: {} }), m('commutateur', { ssh: { osType: 'cisco-ios' } }), m('hote-windows', { windowsExec: true })];
    show(); fireEvent.click((await card('module:plex')).getByRole('button', { name: 'Déployer' }));
    const box = within(await screen.findByTestId('deploy-no-target')); expect(box.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(box.getByRole('button')); expect(create).toHaveBeenCalledWith('hote-docker');
  });
  it('historique : échec traduit et nettoyage', async () => {
    RUN = run({ status: 'failed', code: 'CHECKSUM_MISMATCH', access: null, cleanable: true });
    show(); fireEvent.click(await screen.findByRole('tab', { name: 'Déploiements' }));
    fireEvent.click(within(await screen.findByTestId('run-d1')).getByRole('button', { name: 'Détails' }));
    expect(await screen.findByTestId('deploy-state')).toHaveTextContent('L\'empreinte de l\'installateur ne correspond pas');
    fireEvent.click(screen.getByRole('button', { name: /Nettoyer/ })); await waitFor(() => expect(posts('/deployments/d1/cleanup')).toHaveLength(1));
  });
  it('widget : derniers déploiements', async () => {
    render(<QueryClientProvider client={new QueryClient()}><Widget mode="single" /></QueryClientProvider>);
    expect(await screen.findByText('Terminé')).toBeInTheDocument();
  });
});

describe('app-catalog : éditeur', () => {
  it('recette vide → port → image → module lié → publication', async () => {
    show(); fireEvent.click(await screen.findByRole('tab', { name: 'Mes recettes' })); fireEvent.click(await screen.findByRole('button', { name: 'Nouvelle recette' })); fireEvent.click(screen.getByRole('button', { name: 'Recette vide' }));
    expect((screen.getByRole('button', { name: 'Publier' }) as HTMLButtonElement).disabled).toBe(true); // sans nom
    fireEvent.change(screen.getByLabelText('Nom (FR)'), { target: { value: 'Ma forge' } });
    const go = (n: RegExp) => fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: n }));
    go(/Plateformes/); fireEvent.click(screen.getByRole('checkbox', { name: /Proposer : Conteneur Docker/ }));
    fireEvent.change(screen.getByLabelText(/^Image/), { target: { value: 'gitea/gitea:1.22' } }); fireEvent.click(screen.getByRole('button', { name: 'Publier un port' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une variable' })); fireEvent.change(screen.getByLabelText('Nom de la variable 1'), { target: { value: 'ROOT_URL' } });
    fireEvent.change(screen.getByLabelText('Insérer une variable dans « Valeur de ROOT_URL »'), { target: { value: '{{param.port}}' } });
    go(/Paramètres/); const p = within(screen.getByTestId('param-port')); fireEvent.change(p.getByLabelText('Nom interne'), { target: { value: 'webPort' } }); fireEvent.blur(p.getByLabelText('Nom interne'));
    go(/Général/); await screen.findByRole('option', { name: 'Gitea' }); fireEvent.change(screen.getByLabelText(/^Module OlogicOS lié/), { target: { value: 'gitea' } });
    go(/Instance/); expect(screen.getByLabelText('baseUrl')).toHaveValue('http://{{host}}:{{param.webPort}}'); expect(screen.getByText('Champs obligatoires à remplir : token')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Créer l'instance désactivée/ })); expect(screen.queryByText(/Champs obligatoires/)).toBeNull();
    go(/Vérification/); expect(await screen.findByTestId('recipe-preview')).toHaveTextContent('docker run <password>');
    fireEvent.click(screen.getByRole('button', { name: 'Publier' }));
    await waitFor(() => expect(posts('/recipes')).toHaveLength(1));
    expect(posts('/recipes')[0]).toMatchObject({ name: { fr: 'Ma forge' }, status: 'published', moduleId: 'gitea', recipe: { draft: true, instanceMap: { instanceName: '{{name}}' }, params: [{ key: 'webPort', default: 80 }],
      docker: { image: 'gitea/gitea', tag: '1.22', ports: [{ container: 80, key: 'webPort' }], env: { ROOT_URL: '{{param.webPort}}' }, ready: { type: 'tcp', portKey: 'webPort' } } } });
    expect(await screen.findByText('Recette publiée : elle peut être déployée.')).toBeInTheDocument();
  });
  it('dupliquer une recette du catalogue ouvre l\'éditeur sur la copie ; erreurs renvoyées à leur étape', async () => {
    validation = { ok: false, errors: [{ path: 'docker/env/A', code: 'unknown_param', detail: 'zz' }, { path: 'docker/env/A', code: 'unknown_param', detail: 'zz' }], warnings: [{ path: 'docker/env/B_TOKEN', code: 'plain_secret', detail: 'B_TOKEN' }], preview: null };
    show(); fireEvent.click((await card('module:plex')).getByRole('button', { name: 'Dupliquer' }));
    expect(await screen.findByRole('heading', { name: 'Copie' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Vérification/ })); const err = await screen.findByText('Le paramètre « zz » n\'existe pas'); expect(screen.getByText(/mot de passe en clair/)).toBeInTheDocument();
    fireEvent.click(within(err.closest('li')!).getByRole('button', { name: 'Plateformes' })); expect(screen.getByLabelText(/^Image/)).toHaveValue('plex');
    fireEvent.change(screen.getByLabelText(/^Image/), { target: { value: 'plex2' } }); fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }));
    await waitFor(() => expect(posts('c1', 'PUT')[0]).toMatchObject({ rev: 1, status: 'draft', recipe: { docker: { image: 'plex2' } } }));
  });
  it('Compose : variables détectées transformées en port et en mot de passe généré', async () => {
    show(); fireEvent.click(await screen.findByRole('tab', { name: 'Mes recettes' })); fireEvent.click(await screen.findByRole('button', { name: 'Nouvelle recette' })); fireEvent.click(screen.getByRole('button', { name: 'Recette vide' }));
    fireEvent.change(screen.getByLabelText('Nom (FR)'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: /Plateformes/ })); fireEvent.click(screen.getByRole('tab', { name: 'Docker Compose' })); fireEvent.click(screen.getByRole('checkbox', { name: /Proposer/ }));
    fireEvent.change(screen.getByLabelText(/^Fichier Compose/), { target: { value: 'a: "${WEB_PORT}:3000"\nb: ${DB_PASSWORD}\nc: ${X:-1}' } });
    fireEvent.click(within(screen.getByTestId('missing-env')).getByRole('button')); expect(screen.queryByTestId('missing-env')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }));
    await waitFor(() => expect(posts('/recipes')[0].recipe).toMatchObject({ params: [{ key: 'port', default: 3000 }], generated: [{ key: 'dbPassword' }], compose: { env: { WEB_PORT: '{{param.port}}', DB_PASSWORD: '{{secret.dbPassword}}' } } }));
  });
  it.each(['native', 'windows'])('plateforme %s : formulaire utilisable depuis une recette vide', async (m) => {
    show(); fireEvent.click(await screen.findByRole('tab', { name: 'Mes recettes' })); fireEvent.click(await screen.findByRole('button', { name: 'Nouvelle recette' })); fireEvent.click(screen.getByRole('button', { name: 'Recette vide' }));
    fireEvent.change(screen.getByLabelText('Nom (FR)'), { target: { value: 'x' } }); fireEvent.click(screen.getByRole('button', { name: /Plateformes/ }));
    fireEvent.click(screen.getByRole('tab', { name: m === 'native' ? 'Linux natif' : 'Windows' })); fireEvent.click(screen.getByRole('checkbox', { name: /Proposer/ }));
    if (m === 'native') { fireEvent.change(screen.getByLabelText('Paquets (apt)'), { target: { value: 'nginx  curl' } }); fireEvent.click(screen.getAllByRole('button', { name: 'Ajouter une commande' })[1]!); fireEvent.change(screen.getByLabelText('Commandes de configuration 1'), { target: { value: 'nginx -t' } }); }
    else { fireEvent.change(screen.getByLabelText(/^Adresse de l'installateur/), { target: { value: 'https://x.io/a.exe' } }); fireEvent.click(screen.getByRole('button', { name: 'Ajouter un argument' })); fireEvent.change(screen.getByLabelText(/^Arguments de l'installateur 1/), { target: { value: '/S' } }); }
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }));
    await waitFor(() => expect(posts('/recipes')).toHaveLength(1));
    expect(posts('/recipes')[0].recipe).toMatchObject(m === 'native' ? { native: { apt: { packages: ['nginx', 'curl'] }, setup: ['nginx -t'] } } : { windows: { installer: { url: 'https://x.io/a.exe', type: 'exe', args: ['/S'] } } });
  });
  it('modèle : renommage partout, correspondance proposée, export puis import en brouillon', () => {
    const r = renameKey({ ...multi, docker: { ...multi.docker!, ready: { type: 'tcp', portKey: 'port' } } }, 'param', 'port', 'p2');
    expect([r.params![0]!.key, r.docker!.ports![0]!.key, r.docker!.ready!.portKey, r.native!.setup![0], r.windows!.openPorts![0]]).toEqual(['p2', 'p2', 'p2', 'echo {{param.p2}}', 'p2']);
    expect(guessMap(LINK[0]!.fields, dockerRecipe)).toEqual({ instanceName: '{{name}}', baseUrl: 'http://{{host}}:{{param.port}}' });
    expect(missingEnv('$${A} ${B} ${C:-1} ${B}')).toEqual(['B']); expect([stepOf('native/instanceMap/x'), stepOf('params/0'), stepOf('url'), stepOf('')]).toEqual(['instance', 'params', 'general', 'platforms']);
    const d = importDoc(exportDoc({ ...toDoc(APPS[1]!), status: 'published' })); expect(d).toEqual({ ...toDoc(APPS[1]!), status: 'draft' });
    for (const bad of ['{}', '[]', '{"format":"ologicos-app-recipe","version":1,"recipe":[]}']) expect(() => importDoc(bad)).toThrow();
  });
});

describe('app-catalog : traductions', () => {
  const flat = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, `${p}${k}.`) : [`${p}${k}`])).sort();
  it('parité FR/EN et événements traduits', () => {
    expect(flat(fr)).toEqual(flat(en)); for (const e of manifest.events) expect(fr.events).toHaveProperty(e.split('.')[1]!);
  });
  it('icônes du module, des applications intégrées et de l\'éditeur : toutes connues', () => { expect([manifest.icon, ...builtin.map((b) => b.icon), ...ICONS].filter((i) => !hasIcon(i))).toEqual([]); });
  it('toute clé statique utilisée existe', () => {
    const keys = new Set(flat(fr));
    const src = Object.values(import.meta.glob('./**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>).filter((s) => !s.includes('vi.mock(')).join('\n');
    const used = [...src.matchAll(/\bt\(\s*'([A-Za-z0-9_.]+)'/g), ...src.matchAll(/[?:]\s*'((?:editor|deploy|card|progress|start|recipes)\.[A-Za-z.]+)'/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(100); expect(used.filter((k) => !keys.has(k) && !keys.has(`${k}_one`))).toEqual([]);
  });
});
