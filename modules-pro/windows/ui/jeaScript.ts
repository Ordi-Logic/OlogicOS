// Script PowerShell d'activation WinRM HTTPS + JEA, généré dans le navigateur. Les autorisations ci-dessous doivent couvrir
// exactement ce que backend/telemetryScript.js envoie (vérifié par les tests du module).

export const CIM_CLASSES = [
  'Win32_OperatingSystem', 'Win32_ComputerSystem', 'Win32_Processor', 'Win32_LogicalDisk',
  'Win32_NetworkAdapterConfiguration', 'Win32_Service', 'Win32_PerfFormattedData_PerfProc_Process',
];
export const REGISTRY_PATHS = [
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending',
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired',
  'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager',
];
/** Même liste que PROTECTED_SERVICES de backend/validate.js. */
export const PROTECTED_SERVICES = [
  'WinRM', 'sshd', 'EventLog', 'WinDefend', 'WdNisSvc', 'Sense', 'mpssvc', 'BFE', 'RpcSs', 'RpcEptMapper', 'DcomLaunch', 'Winmgmt',
  'LSM', 'SamSs', 'Netlogon', 'NTDS', 'Kdc', 'gpsvc', 'ProfSvc', 'Schedule', 'PlugPlay', 'Power', 'CryptSvc', 'Dhcp', 'Dnscache', 'nsi',
];

export const DEFAULT_ACCOUNT = 'svc_ologicos';
export const DEFAULT_CONFIGURATION = 'OlogicOS-Monitoring';

/** Chaîne PowerShell littérale : aucune interpolation ; les apostrophes typographiques délimitent aussi une chaîne. */
export const psQuote = (s: string) => `'${s.replace(/['‘’‚‛]/g, '$&$&')}'`;

export function isUsablePassword(p: string) {
  return p.length >= 14 && p.length <= 127 && !/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(p);
}

export function generatePassword(length = 28) {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!#%+-.:=?@_'];
  const all = sets.join('');
  const pick = (chars: string) => {
    const limit = 256 - (256 % chars.length); // rejet : pas de biais de modulo
    const b = new Uint8Array(1);
    do crypto.getRandomValues(b); while (b[0]! >= limit);
    return chars[b[0]! % chars.length]!;
  };
  for (;;) {
    const p = Array.from({ length }, () => pick(all)).join('');
    if (sets.every((set) => [...p].some((c) => set.includes(c)))) return p;
  }
}

export function buildJeaScript({ password, configurationName = DEFAULT_CONFIGURATION, lang = 'fr' }: { password: string; configurationName?: string; lang?: string }) {
  if (!isUsablePassword(password)) throw new Error('invalid_password');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(configurationName) || configurationName.toLowerCase() === 'microsoft.powershell') throw new Error('invalid_configuration');
  const c = (fr: string, en: string) => (lang.startsWith('fr') ? fr : en);
  const list = (items: string[]) => items.map(psQuote).join(', ');
  const name = '[A-Za-z0-9_.$ -]+';
  const guarded = `^(?!(?:${PROTECTED_SERVICES.join('|')})$)${name}$`;
  return `#Requires -RunAsAdministrator
#Requires -Version 5.1
# ==============================================================================
# OlogicOS - ${c('Configuration WinRM Sécurisée (HTTPS 5986 uniquement + JEA)', 'Hardened WinRM setup (HTTPS 5986 only + JEA)')}
# ${c("Exécuter en tant qu'Administrateur sur l'hôte Windows cible (sans toucher au pare-feu)", 'Run as Administrator on the target Windows host (the firewall is not modified)')}
# ==============================================================================
$ErrorActionPreference = 'Stop'
$ServiceAccount  = ${psQuote(DEFAULT_ACCOUNT)}
$ServicePassword = ConvertTo-SecureString ${psQuote(password)} -AsPlainText -Force
$JeaConfigName   = ${psQuote(configurationName)}

# 1. ${c('Compte de service local dédié + groupes minimalistes (par SID : indépendant de la langue de Windows)', 'Dedicated local service account + minimal groups (by SID: independent of the Windows language)')}
if (-not (Get-LocalUser -Name $ServiceAccount -ErrorAction SilentlyContinue)) {
    New-LocalUser -Name $ServiceAccount -Password $ServicePassword -Description 'OlogicOS monitoring (JEA)' -PasswordNeverExpires -UserMayNotChangePassword | Out-Null
} else {
    Set-LocalUser -Name $ServiceAccount -Password $ServicePassword
}
foreach ($sid in 'S-1-5-32-580', 'S-1-5-32-573') {   # Remote Management Users, Event Log Readers
    try { Add-LocalGroupMember -SID $sid -Member $ServiceAccount }
    catch [Microsoft.PowerShell.Commands.MemberExistsException] { }
}

# 2. ${c('Activer le service WinRM, sans reconfigurer le pare-feu', 'Enable the WinRM service, without reconfiguring the firewall')}
Set-Service -Name WinRM -StartupType Automatic
Start-Service -Name WinRM

# 3. ${c('Interdire toute communication ou authentification en clair', 'Forbid any cleartext traffic or authentication')}
Set-Item -Path WSMan:\\localhost\\Service\\AllowUnencrypted -Value $false
Set-Item -Path WSMan:\\localhost\\Service\\Auth\\Basic -Value $false
Set-Item -Path WSMan:\\localhost\\Service\\Auth\\Negotiate -Value $true

# 4. ${c('Certificat TLS auto-signé (3 ans, réutilisé s\'il existe déjà) et écouteur HTTPS 5986', 'Self-signed TLS certificate (3 years, reused if present) and HTTPS listener on 5986')}
$cert = Get-ChildItem Cert:\\LocalMachine\\My | Where-Object {
    $_.Subject -eq "CN=$env:COMPUTERNAME" -and $_.Issuer -eq $_.Subject -and $_.HasPrivateKey -and
    $_.NotAfter -gt (Get-Date).AddDays(30) -and ($_.EnhancedKeyUsageList.ObjectId -contains '1.3.6.1.5.5.7.3.1')
} | Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) {
    $cert = New-SelfSignedCertificate -DnsName $env:COMPUTERNAME -CertStoreLocation 'Cert:\\LocalMachine\\My' -NotAfter (Get-Date).AddYears(3)
}
Get-ChildItem WSMan:\\localhost\\Listener | Where-Object { $_.Keys -contains 'Transport=HTTPS' } | Remove-Item -Recurse -Force
New-Item -Path WSMan:\\localhost\\Listener -Transport HTTPS -Address * -CertificateThumbPrint $cert.Thumbprint -Force | Out-Null

# 5. ${c('Point de terminaison JEA à moindres privilèges. Fichiers sous Program Files : modifiables par les administrateurs seulement', 'Least-privilege JEA endpoint. Files live under Program Files: writable by administrators only')}
$jeaDir      = "$env:ProgramFiles\\OlogicOS\\JEA"
New-Item -ItemType Directory -Path $jeaDir -Force | Out-Null
$roleCapPath = "$jeaDir\\OlogicOS.psrc"
$psscPath    = "$jeaDir\\OlogicOS.pssc"

$jeaFunctions = @(
    @{
        Name = 'Get-OlogicWindowsUpdates'
        ScriptBlock = {
            $session = New-Object -ComObject Microsoft.Update.Session
            $searcher = $session.CreateUpdateSearcher()
            $result = $searcher.Search("IsInstalled=0 and IsHidden=0")
            $updates = foreach ($u in $result.Updates) {
                [PSCustomObject]@{
                    Title          = $u.Title
                    KBArticleIDs   = @($u.KBArticleIDs)
                    MsrcSeverity   = if ($u.MsrcSeverity) { $u.MsrcSeverity } else { "Unspecified" }
                    SizeMb         = [math]::Round($u.MaxDownloadSize / 1MB, 1)
                    IsDownloaded   = $u.IsDownloaded
                    RebootRequired = $u.RebootRequired
                }
            }
            @($updates) | ConvertTo-Json -Compress
        }
    },
    @{
        Name = 'Install-OlogicWindowsUpdates'
        ScriptBlock = {
            param([switch]$AutoReboot)
            $session = New-Object -ComObject Microsoft.Update.Session
            $searcher = $session.CreateUpdateSearcher()
            $updatesToInstall = $searcher.Search("IsInstalled=0 and IsHidden=0").Updates
            if ($updatesToInstall.Count -eq 0) {
                return (@{ installed = 0; resultCode = 2; rebootRequired = $false } | ConvertTo-Json -Compress)
            }
            $downloader = $session.CreateUpdateDownloader()
            $downloader.Updates = $updatesToInstall
            $downloader.Download() | Out-Null

            $installer = $session.CreateUpdateInstaller()
            $installer.Updates = $updatesToInstall
            $installResult = $installer.Install()

            if ($AutoReboot -and $installResult.RebootRequired) {
                Restart-Computer -Force
            }
            @{
                installed      = $updatesToInstall.Count
                resultCode     = $installResult.ResultCode
                rebootRequired = $installResult.RebootRequired
            } | ConvertTo-Json -Compress
        }
    },
    @{
        Name = 'Restart-OlogicComputer'
        ScriptBlock = {
            & "$env:SystemRoot\\System32\\shutdown.exe" /r /f /t 15 /d p:0:0 /c 'OlogicOS'
            if ($LASTEXITCODE -ne 0) { throw 'OlogicRebootFailed' }
            @{ scheduled = $true; delaySec = 15 } | ConvertTo-Json -Compress
        }
    }
)

New-PSRoleCapabilityFile -Path $roleCapPath \`
    -ModulesToImport 'CimCmdlets', 'Microsoft.PowerShell.Diagnostics', 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility' \`
    -VisibleCmdlets @(
        @{ Name = 'Get-CimInstance'; Parameters = @(
            @{ Name = 'ClassName'; ValidateSet = ${list(CIM_CLASSES)} },
            @{ Name = 'Filter' }) },
        @{ Name = 'Get-WinEvent'; Parameters = @(
            @{ Name = 'LogName'; ValidateSet = 'System', 'Application' },
            @{ Name = 'FilterXPath' },
            @{ Name = 'MaxEvents' }) },
        @{ Name = 'Get-Counter'; Parameters = @(@{ Name = 'Counter' }) },
        @{ Name = 'Get-ItemProperty'; Parameters = @(
            @{ Name = 'Path'; ValidateSet = ${list(REGISTRY_PATHS)} },
            @{ Name = 'Name'; ValidateSet = 'PendingFileRenameOperations' }) },
        'ConvertTo-Json',
        @{ Name = 'Start-Service'; Parameters = @(@{ Name = 'Name'; ValidatePattern = ${psQuote(`^${name}$`)} }) },
        @{ Name = 'Stop-Service'; Parameters = @(@{ Name = 'Name'; ValidatePattern = ${psQuote(guarded)} }) },
        @{ Name = 'Restart-Service'; Parameters = @(@{ Name = 'Name'; ValidatePattern = ${psQuote(guarded)} }) }
    ) \`
    -VisibleFunctions @('Get-OlogicWindowsUpdates', 'Install-OlogicWindowsUpdates', 'Restart-OlogicComputer') \`
    -FunctionDefinitions $jeaFunctions \`
    -VisibleProviders @('Registry')

New-PSSessionConfigurationFile -Path $psscPath \`
    -SessionType RestrictedRemoteServer \`
    -RunAsVirtualAccount \`
    -RoleDefinitions @{ "$env:COMPUTERNAME\\$ServiceAccount" = @{ RoleCapabilityFiles = $roleCapPath } }

if (Get-PSSessionConfiguration -Name $JeaConfigName -ErrorAction SilentlyContinue) {
    Unregister-PSSessionConfiguration -Name $JeaConfigName -Force -NoServiceRestart
}
Register-PSSessionConfiguration -Name $JeaConfigName -Path $psscPath -Force | Out-Null

# 6. ${c('Activer le journal opérationnel WinRM', 'Enable the WinRM operational log')}
wevtutil sl 'Microsoft-Windows-WinRM/Operational' /e:true

# 7. ${c("Supprimer l'écouteur HTTP non chiffré (port 5985), en dernier : tout le reste est en place", 'Remove the unencrypted HTTP listener (port 5985), last: everything else is in place')}
Get-ChildItem WSMan:\\localhost\\Listener | Where-Object { $_.Keys -contains 'Transport=HTTP' } | Remove-Item -Recurse -Force

Write-Host "${c('Configuration WinRM HTTPS (5986) + JEA ($JeaConfigName) terminée avec succès.', 'WinRM HTTPS (5986) + JEA ($JeaConfigName) setup completed.')}" -ForegroundColor Green
`;
}
