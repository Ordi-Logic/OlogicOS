import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { buildJeaScript, generatePassword, psQuote, CIM_CLASSES, REGISTRY_PATHS, PROTECTED_SERVICES } from './jeaScript';
import type { Snapshot, UpdatesState } from './useWindows';
// @ts-expect-error module backend en JavaScript, sans déclaration de types
import { FUNCTIONS } from '../backend/updateFunctions.js';

const NS = 'mod:windows';
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-12-16T12:00:00Z', status: 'degraded', transport: 'winrm', hostname: 'SRV-AD01', domain: 'corp.local',
  os: { name: 'Microsoft Windows Server 2022 Standard', version: '10.0.20348', build: '20348', arch: '64 bits' },
  uptimeSec: 90000, rebootPending: true, cpu: { usagePct: 12, logical: 4 }, memory: { totalMb: 16384, freeMb: 8192, usedPct: 50 },
  disks: [{ drive: 'C:', label: null, sizeGb: 100, freeGb: 12, usedPct: 88, freePct: 12 }, { drive: 'D:', label: 'Data', sizeGb: 500, freeGb: 400, usedPct: 20, freePct: 80 }],
  alertServices: ['Spooler'],
  events: [{ time: '2026-12-16T11:00:00Z', log: 'System', provider: 'disk', id: 7, level: 1, recordId: 5, message: 'Bad block' }],
  processes: [{ name: 'sqlservr', pid: 42, cpuPct: 30, memoryMb: 2048 }], ...o,
});

const apiFetch = vi.fn();
let SNAP = snap();
let CAN_ACT = true;
let UPDATES: UpdatesState;
const pending = (title: string, kb: string, severity: string) => ({ title, kb: [kb], severity, sizeMb: 12.5, downloaded: false, rebootRequired: true });
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => {},
  useAuthRole: () => CAN_ACT,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'ad01', enabled: true, status: 'ok', config: {} }] }),
  CredentialSourcePicker: () => null,
  useVaultBindings: () => ({ covers: () => false, incomplete: false, payload: () => ({}), testPayload: () => ({}) }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', NS, fr, true, true);
  i18n.addResourceBundle('en', NS, en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  SNAP = snap(); CAN_ACT = true; apiFetch.mockReset();
  UPDATES = { checkedAt: '2026-12-16T10:00:00Z', error: null, stale: false, lastInstall: null, running: null, updates: [pending('Cumulative update', '5034441', 'Critical'), pending('.NET update', '5034439', 'Important'), pending('Removal tool', '890830', 'Moderate')] };
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/a/updates')) return UPDATES;
    if (url.endsWith('/reboot')) return { scheduled: true, delaySec: 15 };
    if (url.endsWith('/latest')) return { snapshot: SNAP };
    if (url.includes('/history')) return { samples: [{ ts: 't1', cpu: 10, memory: 50 }, { ts: 't2', cpu: 20, memory: 51 }] };
    if (url.endsWith('/services')) return { services: [
      { name: 'Spooler', displayName: 'Print Spooler', state: 'Stopped', startMode: 'Auto', account: 'LocalSystem', monitored: false },
      { name: 'W32Time', displayName: 'Windows Time', state: 'Running', startMode: 'Manual', account: 'LocalService', monitored: true },
    ] };
    if (url.endsWith('/test-connection')) return { ok: true, hostname: 'SRV-AD01', os: 'Windows Server 2022', build: '20348', fingerprint: 'ab12' };
    return { ok: true };
  });
});

const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const sources = () => walk(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.tsx'));

describe('conventions du projet', () => {
  it('FR et EN ont exactement les mêmes clés', () => { expect(keys(fr).sort()).toEqual(keys(en).sort()); });
  it('toutes les clés t(\'…\') littérales utilisées existent', () => {
    const have = new Set(keys(fr)); const missing: string[] = [];
    for (const f of sources()) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([a-zA-Z][\w.-]*)'/g)) { if (!have.has(m[1]!) && !have.has(`${m[1]}_one`)) missing.push(`${f.split('/').pop()}: ${m[1]}`); }
    expect(missing).toEqual([]);
  });
  it('événements, champs et codes d\'erreur du backend sont traduits', () => {
    const have = new Set(keys(fr));
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'module.json'), 'utf8')) as { events: string[]; instanceConfig: { schema: { label: string }[] } };
    for (const e of manifest.events) expect(have.has(`events.${e.slice('windows.'.length)}`), e).toBe(true);
    for (const f of manifest.instanceConfig.schema) expect(have.has(f.label), f.label).toBe(true);
    for (const k of ['AUTH', 'AUTH_UNSUPPORTED', 'TLS', 'HOST_KEY', 'TIMEOUT', 'CONNECT', 'PROTOCOL', 'COLLECT_DENIED', 'PROTECTED_SERVICE', 'SERVICE_ACTION_FAILED', 'NOT_FOUND', 'invalid_service']) expect(have.has(`errors.${k}`), k).toBe(true);
  });
  it('aucune couleur hexadécimale en dur', () => {
    for (const f of sources()) expect(readFileSync(f, 'utf8'), f).not.toMatch(/(?:bg|text|border)-\[#|['"]#[0-9a-fA-F]{3,8}['"]/);
  });
});

describe('script JEA', () => {
  const script = buildJeaScript({ password: 'Un-mot-de-passe-solide-1' });
  const backend = (f: string) => readFileSync(join(__dirname, '..', 'backend', f), 'utf8');

  it.each(["O'Neil-password-123", 'dollar$env:TEMP$(calc)x', 'back`tick`n-password', 'curly’; calc; ‘password'])('le mot de passe %s reste une chaîne littérale', (pw) => {
    const line = buildJeaScript({ password: pw }).split('\n').find((l) => l.startsWith('$ServicePassword'))!;
    expect(line).toBe(`$ServicePassword = ConvertTo-SecureString ${psQuote(pw)} -AsPlainText -Force`);
    const inner = psQuote(pw).slice(1, -1);
    expect(inner.replace(/(['‘’‚‛])\1/g, '')).not.toMatch(/['‘’‚‛]/);
  });
  it('refuse un mot de passe avec retour à la ligne et un nom de configuration dangereux', () => {
    expect(() => buildJeaScript({ password: 'aaaaaaaaaaaaaaa\nStop-Computer' })).toThrow();
    expect(() => buildJeaScript({ password: 'Un-mot-de-passe-solide-1', configurationName: 'x"; calc' })).toThrow();
    expect(() => buildJeaScript({ password: 'Un-mot-de-passe-solide-1', configurationName: 'Microsoft.PowerShell' })).toThrow();
  });
  it('charge les modules des cmdlets visibles (régression : CommandNotFound en JEA)', () => {
    expect(script).toContain("-ModulesToImport 'CimCmdlets', 'Microsoft.PowerShell.Diagnostics', 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility'");
  });
  it('HTTPS seulement, JEA, groupes par SID, pas de pare-feu', () => {
    expect(script).toContain('-Transport HTTPS');
    expect(script).toContain("'Transport=HTTP'");
    expect(script).toContain('AllowUnencrypted -Value $false');
    expect(script).toContain('RoleCapabilityFiles = $roleCapPath');
    expect(script).toContain('-Path $psscPath');
    expect(script).toContain('S-1-5-32-580');
    expect(script).toContain('$env:ProgramFiles\\OlogicOS\\JEA');
    expect(script).not.toMatch(/\\\$JeaConfigName/);
    expect(script).not.toMatch(/NetFirewall|netsh|Enable-PSRemoting|quickconfig/i);
    expect(script).not.toContain("'-Force'");
  });
  it('autorise toutes les classes CIM et clés de registre envoyées par le collecteur', () => {
    const src = backend('telemetryScript.js');
    const classes = new Set([...src.matchAll(/'(Win32_\w+)'/g)].map((m) => m[1]));
    expect([...classes].sort()).toEqual([...CIM_CLASSES].sort());
    for (const p of REGISTRY_PATHS) expect(src).toContain(p.replaceAll('\\', '\\\\'));
  });
  it('même liste de services protégés que le backend', () => {
    const src = backend('validate.js');
    const block = /PROTECTED_SERVICES = \[([\s\S]*?)\];/.exec(src)![1]!;
    expect([...block.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(PROTECTED_SERVICES);
  });
  it('le motif Stop/Restart refuse les services critiques et les jokers', () => {
    const pattern = /Name = 'Stop-Service'.*ValidatePattern = '([^']+)'/.exec(script)![1]!;
    const re = new RegExp(pattern, 'i');
    for (const ok of ['Spooler', 'W3SVC', 'MSSQL$SQLEXPRESS', 'WinRMHelper']) expect(re.test(ok), ok).toBe(true);
    for (const bad of ['WinRM', 'windefend', 'EventLog', '*', 'Win*', 'a;b']) expect(re.test(bad), bad).toBe(false);
  });
  it('trois fonctions JEA visibles, et ni New-Object ni Restart-Computer parmi les cmdlets visibles', () => {
    expect(script).toContain("-VisibleFunctions @('Get-OlogicWindowsUpdates', 'Install-OlogicWindowsUpdates', 'Restart-OlogicComputer')");
    expect(script).toContain('-FunctionDefinitions $jeaFunctions');
    const cmdlets = /-VisibleCmdlets @\(([\s\S]*?)\n    \) `/.exec(script)![1]!;
    expect(cmdlets).toContain('Get-CimInstance');
    expect(cmdlets).not.toMatch(/New-Object|Restart-Computer|shutdown|Invoke-/i);
  });
  it.each(Object.entries(FUNCTIONS as Record<string, string>))('%s : même corps en JEA et en SSH', (name, body) => {
    const jea = new RegExp(`Name = '${name}'\\n\\s+ScriptBlock = \\{\\n([\\s\\S]*?)\\n        \\}\\n    \\}`).exec(script)![1]!;
    const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
    expect(lines(jea)).toEqual(lines(body));
  });
  it('mot de passe généré : longueur et quatre familles de caractères', () => {
    const p = generatePassword();
    expect(p).toHaveLength(28);
    for (const re of [/[A-Z]/, /[a-z]/, /\d/, /[^A-Za-z0-9]/]) expect(p).toMatch(re);
  });
});

describe('Widget', () => {
  it('hôte, édition, transport, jauges, services arrêtés et redémarrage', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await waitFor(() => expect(screen.getByTestId('win-widget-host')).toHaveTextContent('SRV-AD01'));
    expect(screen.getByTestId('win-widget-os')).toHaveTextContent('Windows Server 2022');
    expect(screen.getByTestId('win-widget-transport')).toHaveTextContent('WinRM HTTPS');
    expect(screen.getAllByRole('meter')).toHaveLength(3);
    expect(screen.getByTestId('win-widget-services')).toHaveTextContent('1 service arrêté');
    expect(screen.getByTestId('win-widget-reboot')).toBeInTheDocument();
    expect(await screen.findByTestId('win-widget-updates')).toHaveTextContent('3 KB en attente');
  });
  it('aucune mise à jour en attente : pas de badge', async () => {
    UPDATES = { ...UPDATES, updates: [] };
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await waitFor(() => screen.getByTestId('win-widget-host'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/windows/a/updates'));
    expect(screen.queryByTestId('win-widget-updates')).toBeNull();
  });
  it('hôte sain en SSH : ni compteur ni badge de redémarrage', async () => {
    SNAP = snap({ transport: 'ssh', alertServices: [], rebootPending: false });
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" compact />);
    await waitFor(() => expect(screen.getByTestId('win-widget-transport')).toHaveTextContent('SSH'));
    expect(screen.queryByTestId('win-widget-services')).toBeNull();
    expect(screen.queryByTestId('win-widget-reboot')).toBeNull();
  });
});

describe('Workspace', () => {
  const open = async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('win-resources'));
  };
  it('bandeau, ressources par lecteur et quatre onglets', async () => {
    await open();
    expect(screen.getByTestId('win-reboot-banner')).toHaveTextContent('Redémarrage Windows requis');
    expect(screen.getAllByRole('meter')).toHaveLength(4);
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    fireEvent.click(screen.getByRole('tab', { name: /Observateur/ }));
    expect(screen.getByTestId('win-events')).toHaveTextContent('Bad block');
    fireEvent.click(screen.getByRole('tab', { name: /Performance/ }));
    expect(screen.getByTestId('win-processes')).toHaveTextContent('sqlservr');
  });
  it('services : filtres puis démarrage confirmé sur la bonne route', async () => {
    await open();
    await waitFor(() => expect(screen.getAllByTestId('win-svc-row')).toHaveLength(2));
    fireEvent.click(screen.getByTestId('win-filter-monitored'));
    expect(screen.getAllByTestId('win-svc-row')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('win-filter-stopped'));
    fireEvent.click(screen.getByTestId('win-svc-start'));
    expect(apiFetch).not.toHaveBeenCalledWith('/api/modules/windows/a/services/Spooler/start', expect.anything());
    fireEvent.click(screen.getByTestId('win-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/windows/a/services/Spooler/start', { method: 'POST', json: {} }));
  });
  it('viewer : actions désactivées', async () => {
    CAN_ACT = false;
    await open();
    await waitFor(() => screen.getAllByTestId('win-svc-row'));
    for (const b of screen.getAllByTestId('win-svc-restart')) expect(b).toBeDisabled();
    expect(screen.getByTestId('win-refresh')).toBeDisabled();
  });
});

describe('Mises à jour et redémarrage', () => {
  const open = async (tab = true) => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('win-resources'));
    if (tab) fireEvent.click(screen.getByRole('tab', { name: /Mises à jour Windows/ }));
  };
  const posted = (path: string) => apiFetch.mock.calls.filter((c) => c[0] === `/api/modules/windows/a/${path}`);
  it('tableau des correctifs avec lien vers le catalogue Microsoft', async () => {
    await open();
    await waitFor(() => expect(screen.getAllByTestId('win-update-row')).toHaveLength(3));
    expect(screen.getByRole('link', { name: /KB5034441/ })).toHaveAttribute('href', 'https://www.catalog.update.microsoft.com/Search.aspx?q=KB5034441');
    expect(screen.getAllByTestId('win-update-row')[0]).toHaveTextContent('Critique');
  });
  it('recherche à la demande', async () => {
    await open();
    fireEvent.click(screen.getByTestId('win-updates-scan'));
    await waitFor(() => expect(posted('updates/scan')).toHaveLength(1));
  });
  it('installation : rien avant confirmation, redémarrage automatique décoché par défaut', async () => {
    await open();
    await waitFor(() => screen.getAllByTestId('win-update-row'));
    fireEvent.click(screen.getByTestId('win-updates-install'));
    expect(posted('updates/install')).toHaveLength(0);
    expect(screen.getByTestId('win-updates-autoreboot')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('win-confirm'));
    await waitFor(() => expect(posted('updates/install')[0]![1]).toEqual({ method: 'POST', json: { autoReboot: false } }));
  });
  it('installation avec redémarrage automatique', async () => {
    await open();
    await waitFor(() => screen.getAllByTestId('win-update-row'));
    fireEvent.click(screen.getByTestId('win-updates-install'));
    fireEvent.click(screen.getByTestId('win-updates-autoreboot'));
    fireEvent.click(screen.getByTestId('win-confirm'));
    await waitFor(() => expect(posted('updates/install')[0]![1]).toEqual({ method: 'POST', json: { autoReboot: true } }));
  });
  it('installation en cours côté serveur : progression affichée, boutons bloqués', async () => {
    UPDATES = { ...UPDATES, running: { kind: 'install', startedAt: '2026-12-16T11:00:00Z' } };
    await open();
    expect(await screen.findByTestId('win-updates-progress')).toHaveTextContent('ne pas fermer');
    expect(screen.getByTestId('win-updates-install')).toBeDisabled();
    expect(screen.getByTestId('win-updates-scan')).toBeDisabled();
    expect(screen.getByTestId('win-reboot')).toBeDisabled();
  });
  it.each([[2, 'Installation réussie'], [3, 'avec des erreurs'], [4, 'a échoué']])('resultCode %i : %s', async (resultCode, expected) => {
    UPDATES = { ...UPDATES, lastInstall: { at: 'x', error: null, installed: 3, resultCode, rebootRequired: false } };
    await open();
    expect(await screen.findByTestId('win-updates-result')).toHaveTextContent(expected);
  });
  it('redémarrage : confirmation nommant le serveur, rien avant', async () => {
    await open(false);
    fireEvent.click(screen.getByTestId('win-reboot'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Redémarrer « ad01 »');
    expect(posted('reboot')).toHaveLength(0);
    fireEvent.click(screen.getByTestId('win-confirm'));
    expect(await screen.findByTestId('win-reboot-requested')).toHaveTextContent('15 secondes');
    expect(posted('reboot')).toHaveLength(1);
  });
  it('bouton aussi présent dans la bannière « redémarrage requis »', async () => {
    await open(false);
    expect(screen.getByTestId('win-reboot-banner-action')).toBeInTheDocument();
  });
  it('non admin : ni installation ni redémarrage', async () => {
    CAN_ACT = false;
    await open();
    expect(screen.queryByTestId('win-updates-install')).toBeNull();
    expect(screen.queryByTestId('win-reboot')).toBeNull();
    expect(screen.queryByTestId('win-reboot-banner-action')).toBeNull();
    expect(screen.getByTestId('win-updates-scan')).toBeDisabled();
  });
});

describe('Settings', () => {
  const open = async (props: Record<string, unknown> = {}) => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="windows" onClose={() => {}} {...props} />);
  };
  const fill = () => {
    fireEvent.change(screen.getByTestId('win-field-instanceName'), { target: { value: 'ad01' } });
    fireEvent.change(screen.getByTestId('win-field-host'), { target: { value: '10.0.0.7' } });
    fireEvent.change(screen.getByTestId('win-field-username'), { target: { value: 'svc_ologicos' } });
    fireEvent.change(screen.getByTestId('win-field-password'), { target: { value: 'pw' } });
  };
  it('configuration vide = endpoint standard envoyé explicitement', async () => {
    await open();
    fill();
    fireEvent.change(screen.getByTestId('win-field-winrmConfigurationName'), { target: { value: '' } });
    fireEvent.submit(screen.getByTestId('win-settings'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/instances', expect.objectContaining({ json: expect.objectContaining({ config: expect.objectContaining({ winrmConfigurationName: 'Microsoft.PowerShell', winrmPort: 5986, winrmCertSha256: 'none' }) }) })));
  });
  it('test de connexion puis épinglage du certificat', async () => {
    await open();
    fill();
    fireEvent.click(screen.getByTestId('win-test'));
    fireEvent.click(await screen.findByTestId('win-pin'));
    expect(screen.getByTestId('win-field-winrmCertSha256')).toHaveValue('ab12');
  });
  it('test refusé : le détail technique est affiché', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: 'COLLECT_DENIED', detail: 'Get-CimInstance -> CommandNotFoundException' });
    await open();
    fill();
    fireEvent.click(screen.getByTestId('win-test'));
    expect(await screen.findByTestId('win-test-detail')).toHaveTextContent('Get-CimInstance -> CommandNotFoundException');
  });
  it('préremplissage du scanner en SSH', async () => {
    await open({ defaults: { name: 'Windows (10.0.0.9)', config: { host: '10.0.0.9', transport: 'ssh', sshPort: 22 } } });
    expect(screen.getByTestId('win-transport')).toHaveValue('ssh');
    expect(screen.getByTestId('win-field-host')).toHaveValue('10.0.0.9');
    expect(screen.queryByTestId('win-prepare')).toBeNull();
  });
  it('panneau de préparation : copie impossible sans mot de passe, puis copie du script', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await open();
    expect(screen.getByTestId('win-prepare-copy')).toBeDisabled();
    fireEvent.click(screen.getByTestId('win-prepare-generate'));
    fireEvent.click(screen.getByTestId('win-prepare-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0]![0]).toContain('Register-PSSessionConfiguration');
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
