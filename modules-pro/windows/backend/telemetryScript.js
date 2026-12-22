// Collecte Windows décrite en DONNÉES : des pipelines de cmdlets structurés, sans variable, hashtable ni scriptblock.
// C'est ce que permet un point de terminaison JEA (NoLanguage). WinRM les envoie tels quels en PSRP ; SSH les rend en PowerShell
// (renderScript). Les calculs (pourcentages, uptime, tri) sont faits côté Node, dans collector.js.
// Toute cmdlet, classe CIM ou clé de registre ajoutée ici doit aussi être autorisée dans ui/jeaScript.ts.

// Pas de Select-Object : en session RestrictedRemoteServer c'est un proxy dont -Property n'accepte que les propriétés de Get-Command.
// -Depth 1 borne la taille (CimClass, etc. sont réduits à du texte) ; collector.js ne lit que les champs utiles.
const json = { name: 'ConvertTo-Json', params: { Compress: true, Depth: 1 } };
const cim = (className, filter) => [{ name: 'Get-CimInstance', params: { ClassName: className, ...(filter ? { Filter: filter } : {}) } }, json];
const events = (log) => [
  { name: 'Get-WinEvent', params: { LogName: log, FilterXPath: '*[System[(Level=1 or Level=2) and TimeCreated[timediff(@SystemTime) <= 86400000]]]', MaxEvents: 15 } },
  json,
];
const reg = (path) => [{ name: 'Get-ItemProperty', params: { Path: path } }, json];

export const REG_KEYS = {
  cbs: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending',
  wu: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired',
  session: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager',
};

export const SECTIONS = [
  { key: 'os', commands: cim('Win32_OperatingSystem') },
  { key: 'computer', commands: cim('Win32_ComputerSystem') },
  // Classe CIM et non Get-Counter : les noms de compteurs de performance sont traduits sur un Windows non anglophone.
  { key: 'cpu', commands: cim('Win32_Processor') },
  { key: 'disks', commands: cim('Win32_LogicalDisk', 'DriveType=3') },
  { key: 'net', commands: cim('Win32_NetworkAdapterConfiguration', 'IPEnabled=TRUE') },
  { key: 'services', commands: cim('Win32_Service') },
  { key: 'eventsSystem', commands: events('System') },
  { key: 'eventsApplication', commands: events('Application') },
  { key: 'processes', commands: cim('Win32_PerfFormattedData_PerfProc_Process') },
  { key: 'rebootCbs', commands: reg(REG_KEYS.cbs) },
  { key: 'rebootWu', commands: reg(REG_KEYS.wu) },
  { key: 'rebootRename', commands: [{ name: 'Get-ItemProperty', params: { Path: REG_KEYS.session, Name: 'PendingFileRenameOperations' } }, json] },
];

/**
 * Erreurs PowerShell qui décrivent un état normal de l'hôte (clé de registre absente, aucun événement), par section.
 */
export const EXPECTED_ERRORS = {
  eventsSystem: /NoMatchingEventsFound/i, eventsApplication: /NoMatchingEventsFound/i,
  rebootCbs: /PathNotFound/i, rebootWu: /PathNotFound/i, rebootRename: /PathNotFound|PSArgumentException/i,
};
export const SERVICE_SECTIONS = SECTIONS.filter((s) => s.key === 'services');

const VERBS = { start: 'Start-Service', stop: 'Stop-Service', restart: 'Restart-Service' };
/** Action puis relecture de l'état. `name` est déjà validé par checkService (ni joker, ni apostrophe). */
export function serviceActionSections(name, action) {
  return [
    { key: 'action', commands: [{ name: VERBS[action], params: { Name: name } }] },
    { key: 'state', commands: cim('Win32_Service', `Name='${name}'`) },
  ];
}

// PowerShell traite aussi les apostrophes typographiques comme délimiteurs de chaîne.
const quote = (s) => `'${String(s).replace(/['‘’‚‛]/g, '$&$&')}'`;
const param = ([k, v]) => {
  if (v === true) return `-${k}`;
  if (typeof v === 'number') return `-${k} ${v}`;
  if (Array.isArray(v)) return `-${k} ${v.map(quote).join(',')}`;
  return `-${k} ${quote(v)}`;
};
export const renderPipeline = (commands) => commands.map((c) => [c.name, ...Object.entries(c.params ?? {}).map(param)].join(' ')).join(' | ');

export const MARK = '@@ologicos:';
/**
 * Script envoyé sur stdin de `powershell.exe -Command -`. Une ligne par section (ce mode lit l'entrée ligne à ligne) :
 * marqueur + identifiants des erreurs, puis la sortie de la section.
 */
export function renderScript(sections) {
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    ...sections.flatMap((s) => [...(s.prelude ? [s.prelude] : []), `$Error.Clear(); $o = @(${renderPipeline(s.commands)}); '${MARK}${s.key}:' + (@($Error | ForEach-Object { $_.FullyQualifiedErrorId }) -join '|'); $o`]),
    `'${MARK}end:'`,
    'exit',
    '',
  ].join('\n');
}
