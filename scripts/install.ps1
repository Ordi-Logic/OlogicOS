#Requires -Version 5.1
<#
.SYNOPSIS
  Installateur d'OlogicOS pour Windows : télécharge la dernière release GitHub (vérifiée par SHA-256)
  et l'installe en local (tâche planifiée) ou avec Docker Desktop. Équivalent de scripts/install.sh.

.DESCRIPTION
  À lancer dans un PowerShell « Administrateur » (téléchargez d'abord le fichier, puis exécutez-le) :
    powershell -ExecutionPolicy Bypass -File .\install.ps1
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Mode native -InstallNode -InstallMongo -Yes
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Mode docker -Port 8080
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Role satellite -MasterUrl https://maitre.example.com -EnrollToken olenr_... -Yes

.PARAMETER Mode           native (Node.js + tâche planifiée) ou docker (Docker Desktop).
.PARAMETER Dir            Dossier d'installation (défaut C:\OlogicOS ; application dans <dir>\app). Sans espace.
.PARAMETER Port           Port HTTP (défaut 3000).
.PARAMETER Version        Release à installer (défaut : la dernière).
.PARAMETER MongoUri       URI d'une base MongoDB existante.
.PARAMETER Role           master (défaut) ou satellite (agent distant : sans MongoDB ni interface, connexion SORTANTE).
.PARAMETER MasterUrl      Satellite : URL du canal satellite du maître (https://hôte:3001, TLS obligatoire).
.PARAMETER MasterFingerprint  Satellite : empreinte SHA-256 du certificat du maître (affichée par la console).
.PARAMETER EnrollToken    Satellite : jeton d'enrôlement à usage unique (olenr_...).
.PARAMETER SatelliteName  Satellite : nom informatif.
.PARAMETER ServiceUser    Compte local qui exécute la tâche (défaut : ologicos, créé avec un mot de passe aléatoire).
.PARAMETER UseSystem      Exécute la tâche sous NT AUTHORITY\SYSTEM au lieu d'un compte dédié (moins sûr).
.PARAMETER InstallNode    Installe Node.js 22 LTS sans demander s'il est absent ou trop ancien.
.PARAMETER InstallMongo   Installe MongoDB 8.0 sans demander s'il n'est pas détecté.
.PARAMETER OpenFirewall   Ouvre le port HTTP dans le pare-feu Windows (mode native, console maître).
.PARAMETER Yes            Aucune question (Node.js et MongoDB ne sont installés que sur option explicite).
.PARAMETER DryRun         Affiche ce qui serait fait, sans rien modifier.
#>
[CmdletBinding()]
param(
  [string]$Mode = '',
  [string]$Dir = 'C:\OlogicOS',
  [string]$Port = '3000',
  [string]$Version = '',
  [string]$MongoUri = '',
  [string]$Role = 'master',
  [string]$MasterUrl = '',
  [string]$MasterFingerprint = '',
  [string]$EnrollToken = '',
  [string]$SatelliteName = '',
  [string]$ServiceUser = 'ologicos',
  [switch]$UseSystem,
  [switch]$InstallNode,
  [switch]$InstallMongo,
  [switch]$OpenFirewall,
  [Alias('y')][switch]$Yes,
  [switch]$DryRun,
  [Alias('h')][switch]$Help
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest est très lent avec la barre de progression (PS 5.1)

$script:Repo = 'Ordi-Logic/OlogicOS'
$script:MongoVersion = '8.0.4'
$script:TaskName = 'OlogicOS'
$script:App = ''
$script:Staging = ''
$script:Tmp = ''
$script:CreatedDir = $false
$script:ServicePassword = $null
$script:Deferred = [System.Collections.Generic.List[string]]::new()
$script:Failed = $false
$script:IsWin = ([Environment]::OSVersion.Platform -eq 'Win32NT')

# ---------------------------------------------------------------- Affichage
function Step($m) { Write-Host ''; Write-Host "==> $m" -ForegroundColor White }
function Ok($m)   { Write-Host "  v $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  ! $m" -ForegroundColor Yellow }
function Die($m)  { throw [System.InvalidOperationException]::new([string]$m) }
function Have($n) { [bool](Get-Command $n -ErrorAction SilentlyContinue) }

# Problème non bloquant : signalé tout de suite, puis rappelé à la toute fin.
function Add-Deferred($m) { Warn $m; $script:Deferred.Add([string]$m) }
function Show-Deferred {
  if ($script:Deferred.Count -eq 0) { return }
  Write-Host ''
  Write-Host 'À corriger :' -ForegroundColor Yellow
  foreach ($m in $script:Deferred) { Write-Host "  ! $m" -ForegroundColor Yellow }
}

function Show-Usage {
  Get-Help $PSCommandPath -Detailed
}

function Confirm-Ask($q) {
  if ($Yes -or -not [Environment]::UserInteractive) { return $false }
  $a = Read-Host "  $q [o/N]"
  return ($a -match '^(o|oui|y|yes)$')
}

function Invoke-Soft([scriptblock]$Command) {
  # PowerShell 5.1 : si stderr est redirigé (ISE, session distante, 2>&1), 'Stop' rend fatale la première
  # ligne écrite par un exécutable natif, même un simple avertissement. Juger ensuite sur $LASTEXITCODE.
  $ErrorActionPreference = 'Continue'
  & $Command
}

function Invoke-Native {
  # Lance un exécutable natif et échoue sur un code de sortie non nul.
  param([string]$File, [string[]]$Arguments, [string]$Error_)
  Invoke-Soft { & $File @Arguments }
  if ($LASTEXITCODE -ne 0) { Die $Error_ }
}

function Test-PortBusy([int]$p) {
  $c = [System.Net.Sockets.TcpClient]::new()
  try {
    $t = $c.ConnectAsync('127.0.0.1', $p)
    return ($t.Wait(700) -and $c.Connected)
  } catch { return $false } finally { $c.Dispose() }
}

function Get-FileSha256([string]$f) { (Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLowerInvariant() }

function Save-Download([string]$url, [string]$dest, [string]$err) {
  try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $dest } catch { Die $err }
}

# ---------------------------------------------------------------- Validation
function Test-MongoUri([string]$u) { $u -match '^mongodb(\+srv)?://[^\s''"]+$' }

function Test-Arguments {
  if ($script:Role -notmatch '^(master|satellite)$') { Die "-Role invalide : $Role (master ou satellite)." }
  if ($Role -eq 'master') {
    if ($MasterUrl -or $MasterFingerprint -or $EnrollToken -or $SatelliteName) { Die "-MasterUrl, -MasterFingerprint, -EnrollToken et -SatelliteName ne valent qu'avec -Role satellite." }
  } else {
    if ($MongoUri) { Die "Un satellite n'utilise pas MongoDB : retirez -MongoUri." }
    if ($MasterUrl -notmatch '^https://[\[\]A-Za-z0-9.:_-]+(/[A-Za-z0-9._~/-]*)?$') { Die '-MasterUrl invalide (https://hôte:port du canal satellite, sans identifiants) : le canal est toujours chiffré.' }
    $script:MasterUrl = $MasterUrl.TrimEnd('/')
    if ($MasterFingerprint) {
      $fp = ($MasterFingerprint.ToLower() -replace '^sha256[:=]?', '') -replace '[: -]', ''
      if ($fp -notmatch '^[0-9a-f]{64}$') { Die '-MasterFingerprint invalide (SHA-256 : 64 caractères hexadécimaux).' }
      $script:MasterFingerprint = "sha256:$fp"
    }
    if ($EnrollToken -notmatch '^olenr_[A-Za-z0-9]+\.[A-Za-z0-9_-]+$') { Die '-EnrollToken invalide (jeton « olenr_... » copié depuis la console maître).' }
    if ($SatelliteName -and $SatelliteName -notmatch '^[A-Za-z0-9._ -]{1,60}$') { Die '-SatelliteName invalide.' }
    $script:TaskName = 'OlogicOS-Satellite'
  }
  if ($Port -notmatch '^[0-9]{1,5}$' -or [int]$Port -lt 1 -or [int]$Port -gt 65535) { Die "Port invalide : $Port" }
  $script:Port = [string][int]$Port
  if ($Dir -notmatch '^[A-Za-z]:[\\/][A-Za-z0-9._\\/-]*$' -or $Dir -match '(^|[\\/])\.\.([\\/]|$)') {
    Die '-Dir doit être un chemin absolu (ex. C:\OlogicOS), sans espace ni « .. ».'
  }
  $script:Dir = $Dir.TrimEnd('\', '/').Replace('/', '\')
  $script:App = Join-Path $script:Dir 'app'
  if (-not $UseSystem -and $ServiceUser -notmatch '^[A-Za-z][A-Za-z0-9_-]{0,19}$') { Die '-ServiceUser invalide (1 à 20 caractères alphanumériques).' }
  if ($Version) {
    $script:Version = 'v' + $Version.TrimStart('v')
    if ($script:Version -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$') { Die "Version invalide : $Version" }
  }
  if ($MongoUri -and -not (Test-MongoUri $MongoUri)) { Die '-MongoUri invalide (mongodb:// ou mongodb+srv://, sans espace ni guillemet).' }
}

function Select-Mode {
  if (-not $Mode) {
    if ($Yes -or -not [Environment]::UserInteractive) { Die 'Précisez -Mode native ou docker.' }
    Write-Host ''
    Write-Host '  Comment voulez-vous installer OlogicOS ?'
    Write-Host "    1) Local        - Node.js, tâche planifiée Windows"
    Write-Host '    2) Docker       - Docker Desktop (conteneurs OlogicOS + MongoDB pour la console maître)'
    while (-not $script:Mode) {
      switch (Read-Host '  Choix [1-2]') { '1' { $script:Mode = 'native' } '2' { $script:Mode = 'docker' } default { Warn 'Choix invalide.' } }
    }
  }
  if ($script:Mode -notmatch '^(native|docker)$') { Die "Mode invalide : $Mode (native ou docker)." }
}

# ---------------------------------------------------------------- Vérifications
function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-Preflight {
  Step 'Vérifications'
  if (-not $script:IsWin) {
    if ($DryRun) { Warn 'Système non Windows : simulation uniquement.' } else { Die 'Ce script ne fonctionne que sous Windows (Linux : scripts/install.sh).' }
  } else {
    if (-not $DryRun -and -not (Test-Admin)) { Die 'Lancez ce script dans un PowerShell « Exécuter en tant qu''administrateur ».' }
    if ([Environment]::OSVersion.Version.Major -lt 10) { Die 'Windows 10 / Server 2016 ou plus récent est requis.' }
    if (-not (Have 'tar.exe')) { Die 'tar.exe est introuvable (fourni avec Windows 10 1803+ / Server 2019+).' }
  }
  if (Test-Path -LiteralPath $App) { Die "$App existe déjà. Rien n'a été modifié : pour mettre à jour, voir INSTALL.md." }
  if ((Test-Path -LiteralPath $Dir) -and (Get-ChildItem -LiteralPath $Dir -Force | Select-Object -First 1)) {
    Die "$Dir existe et n'est pas vide. Choisissez un autre dossier avec -Dir."
  }
  if ($script:IsWin -and $Mode -eq 'native' -and (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
    Die "La tâche planifiée « $TaskName » existe déjà. Rien n'a été modifié."
  }
  if ($Role -eq 'master' -and (Test-PortBusy ([int]$Port))) { Die "Le port $Port est déjà utilisé. Choisissez-en un autre avec -Port." }
  if ($Role -eq 'satellite') { Ok "Système prêt (satellite, mode $Mode, dossier $Dir, maître $MasterUrl)" }
  else { Ok "Système prêt (mode $Mode, port $Port, dossier $Dir)" }
}

function Resolve-Version {
  Step 'Recherche de la release GitHub'
  if (-not $Version) {
    try {
      $r = Invoke-RestMethod -UseBasicParsing -Headers @{ Accept = 'application/vnd.github+json'; 'User-Agent' = 'ologicos-installer' } `
        -Uri "https://api.github.com/repos/$Repo/releases/latest"
    } catch { Die 'Impossible d''interroger GitHub (réseau, ou limite de requêtes). Réessayez, ou précisez -Version.' }
    if ("$($r.tag_name)" -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$') { Die 'Aucune release exploitable trouvée.' }
    $script:Version = $r.tag_name
  }
  Ok "Version à installer : $Version"
}

# ---------------------------------------------------------------- Node.js
# Contrainte de Vite : ^20.19 || >=22.12
function Test-NodeOk {
  if (-not (Have 'node') -or -not (Have 'npm.cmd')) { return $false }
  $v = (Invoke-Soft { & node -v 2>$null }) -replace '^v', ''
  if ($v -notmatch '^(\d+)\.(\d+)') { return $false }
  $a = [int]$Matches[1]; $b = [int]$Matches[2]
  return (($a -eq 20 -and $b -ge 19) -or ($a -eq 22 -and $b -ge 12) -or $a -gt 22)
}

function Update-SessionPath {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine'); $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($m, $u) | Where-Object { $_ }) -join ';'
}

function Install-NodeJs {
  $arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { Die "Architecture $env:PROCESSOR_ARCHITECTURE non prise en charge : installez Node.js 22 manuellement." } }
  $base = 'https://nodejs.org/dist/latest-v22.x'
  try { $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content } catch { Die 'Impossible de joindre nodejs.org.' }
  $line = ($sums -split "`n") | Where-Object { $_ -match "^[a-f0-9]{64}\s+node-v22\.\d+\.\d+-win-$arch\.zip\s*$" } | Select-Object -First 1
  if (-not $line) { Die "Archive Node.js introuvable pour win-$arch." }
  $hash, $file = ($line.Trim() -split '\s+')
  $dest = Join-Path $env:ProgramFiles 'nodejs'
  if ((Test-Path -LiteralPath $dest) -and (Get-ChildItem -LiteralPath $dest -Force | Select-Object -First 1)) {
    Die "$dest existe et n'est pas vide : mettez Node.js à jour avec la méthode qui l'a installé."
  }
  $zip = Join-Path $Tmp $file
  Save-Download "$base/$file" $zip 'Téléchargement de Node.js échoué.'
  if ((Get-FileSha256 $zip) -ne $hash) { Die 'Somme SHA-256 de Node.js incorrecte.' }
  $x = Join-Path $Tmp 'node-x'
  Expand-Archive -LiteralPath $zip -DestinationPath $x -Force
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  Copy-Item -Path (Join-Path (Join-Path $x ($file -replace '\.zip$', '')) '*') -Destination $dest -Recurse -Force
  $mp = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if (($mp -split ';') -notcontains $dest) { [Environment]::SetEnvironmentVariable('Path', "$mp;$dest", 'Machine') }
  Update-SessionPath
}

function Initialize-Node {
  Step 'Node.js'
  if (Test-NodeOk) { Ok "Node.js $(Invoke-Soft { & node -v }) ($((Get-Command node).Source))"; return }
  if (Have 'node') { Warn "Node.js $(Invoke-Soft { & node -v 2>$null }) trouvé, mais OlogicOS exige 20.19+ ou 22.12+ (avec npm)." }
  else { Warn 'Node.js n''est pas installé (version requise : 20.19+ ou 22.12+).' }
  if ($DryRun) { Ok '[dry-run] installation de Node.js 22 LTS proposée'; return }
  if ($InstallNode -or (Confirm-Ask "Installer Node.js 22 LTS (nodejs.org, dans $env:ProgramFiles\nodejs) ?")) {
    Install-NodeJs
    if (-not (Test-NodeOk)) { Die 'Node.js a été installé mais reste inutilisable.' }
    Ok "Node.js $(Invoke-Soft { & node -v }) installé"
  } else { Die 'Installez Node.js 22 (https://nodejs.org) puis relancez, ou ajoutez -InstallNode.' }
}

# ---------------------------------------------------------------- MongoDB
function Test-Avx {
  # 39 = PF_AVX_INSTRUCTIONS_AVAILABLE. Détection impossible : on ne signale rien.
  try {
    Add-Type -Namespace Win32 -Name Cpu -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(int f);'
    return [Win32.Cpu]::IsProcessorFeaturePresent(39)
  } catch { return $true }
}

function Install-MongoDb {
  if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { Die "MongoDB 8.0 n'est pas publié pour $env:PROCESSOR_ARCHITECTURE sous Windows. Utilisez -MongoUri." }
  $msi = Join-Path $Tmp "mongodb-$MongoVersion.msi"
  Save-Download "https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-$MongoVersion-signed.msi" $msi 'Téléchargement de MongoDB échoué.'
  # Pas de somme publiée avec le MSI : on exige une signature Authenticode valide de MongoDB, Inc.
  $sig = Get-AuthenticodeSignature -LiteralPath $msi
  # Windows entoure de guillemets une valeur contenant une virgule : O="MONGODB, INC." (-notmatch ignore la casse).
  $signer = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { 'aucun' }
  if ($sig.Status -ne 'Valid' -or $signer -notmatch '(^|, )O="?MongoDB, Inc\."?(,|$)') {
    Die "Signature du MSI MongoDB invalide (état : $($sig.Status), signataire : $signer) : installation refusée."
  }
  $log = Join-Path $Tmp 'mongodb-install.log'
  $p = Start-Process -FilePath msiexec.exe -Wait -PassThru -ArgumentList @('/i', "`"$msi`"", '/qn', '/norestart', 'ADDLOCAL=ServerService', 'SHOULD_INSTALL_COMPASS=0', '/l*v', "`"$log`"")
  if ($p.ExitCode -notin 0, 3010) { Die "Installation de MongoDB échouée (code $($p.ExitCode))." }
  for ($i = 0; $i -lt 30; $i++) {
    if (Test-PortBusy 27017) { Ok 'MongoDB 8.0 installé (écoute sur 127.0.0.1:27017)'; return }
    Start-Sleep -Seconds 1
  }
  Die 'MongoDB est installé mais ne répond pas : vérifiez le service « MongoDB » (services.msc).'
}

# Un échec de MongoDB n'arrête pas l'installation : l'assistant web demandera l'URI.
function Invoke-MongoInstall {
  try { Install-MongoDb }
  catch { Add-Deferred "MongoDB : $($_.Exception.Message) Installez MongoDB ou indiquez l'URI d'une base existante dans l'assistant web." }
}

function Initialize-Mongo {
  Step 'MongoDB'
  if ($MongoUri) { Ok 'Base fournie par -MongoUri'; return }
  if (Test-PortBusy 27017) { Ok 'MongoDB détecté sur 127.0.0.1:27017'; return }
  Warn 'Aucun MongoDB détecté sur 127.0.0.1:27017.'
  if ($DryRun) { Ok '[dry-run] installer MongoDB, saisir une URI ou continuer sans'; return }
  # MongoDB 5+ exige AVX : on avertit avant de proposer l'installation, sans l'interdire.
  if (-not (Test-Avx)) { Warn 'Ce processeur n''expose pas AVX, requis par MongoDB 5+ : le service risque de ne pas démarrer (sur une VM : type de CPU « host »).' }
  if ($InstallMongo) { Invoke-MongoInstall; return }
  if ($Yes -or -not [Environment]::UserInteractive) { Warn 'On continue sans : l''assistant web demandera l''URI.'; return }
  Write-Host '    1) Installer MongoDB 8.0 sur cette machine'
  Write-Host '    2) Saisir l''URI d''une base existante'
  Write-Host '    3) Continuer sans (l''assistant web demandera l''URI)'
  $choice = ''
  while ($choice -notmatch '^[123]$') {
    $choice = Read-Host '  Choix [1-3]'
    if ($choice -notmatch '^[123]$') { Warn 'Choix invalide.' }
  }
  switch ($choice) {
    '1' { Invoke-MongoInstall }
    '2' {
      # Saisie masquée : l'URI peut contenir un mot de passe.
      $sec = Read-Host '  URI MongoDB' -AsSecureString
      $uri = [System.Net.NetworkCredential]::new('', $sec).Password
      if (Test-MongoUri $uri) { $script:MongoUri = $uri; Ok 'URI enregistrée' }
      else { Add-Deferred 'URI MongoDB invalide (mongodb:// ou mongodb+srv://, sans espace ni guillemet), ignorée : saisissez-la dans l''assistant web.' }
    }
    '3' { Ok 'L''URI sera demandée par l''assistant web' }
  }
}

function Initialize-Docker {
  Step 'Docker'
  if (-not (Have 'docker')) {
    Die 'Docker n''est pas installé. Installez Docker Desktop (https://www.docker.com/products/docker-desktop/), démarrez-le, puis relancez.'
  }
  Invoke-Soft { & docker info *> $null }
  if ($LASTEXITCODE -ne 0) { Die 'Le démon Docker ne répond pas (démarrez Docker Desktop).' }
  Invoke-Soft { & docker compose version *> $null }
  if ($LASTEXITCODE -ne 0) { Die 'Docker Compose v2 est requis.' }
  if (& docker ps -aq --filter 'label=com.docker.compose.project=ologicos') { Die 'Des conteneurs du projet Compose « ologicos » existent déjà. Rien n''a été modifié.' }
  Ok (& docker --version)
}

# ---------------------------------------------------------------- Compte de service
function New-RandomPassword {
  $b = [byte[]]::new(24)
  $g = [System.Security.Cryptography.RandomNumberGenerator]::Create(); $g.GetBytes($b); $g.Dispose()
  # Suffixe fixe : garantit les 4 classes de caractères exigées par une éventuelle stratégie de mots de passe.
  return ([Convert]::ToBase64String($b) + 'aA1!')
}

function Initialize-ServiceAccount {
  if ($UseSystem) { Warn 'Exécution sous NT AUTHORITY\SYSTEM (moins sûr qu''un compte dédié).'; return }
  Step "Compte de service ($ServiceUser)"
  $desc = 'Compte de service OlogicOS'
  $existing = Get-LocalUser -Name $ServiceUser -ErrorAction SilentlyContinue
  if ($existing -and $existing.Description -ne $desc) { Die "Le compte local $ServiceUser existe déjà et n'a pas été créé par OlogicOS. Choisissez un autre nom avec -ServiceUser." }
  $script:ServicePassword = New-RandomPassword
  $sec = ConvertTo-SecureString $script:ServicePassword -AsPlainText -Force
  if ($existing) { Set-LocalUser -Name $ServiceUser -Password $sec }
  else {
    New-LocalUser -Name $ServiceUser -Password $sec -Description $desc -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires | Out-Null
    # Le compte n'a besoin d'aucun groupe : on le sort de « Utilisateurs » pour éviter l'ouverture de session interactive.
    Remove-LocalGroupMember -SID 'S-1-5-32-545' -Member $ServiceUser -ErrorAction SilentlyContinue
  }
  Ok "Compte local $ServiceUser prêt (mot de passe aléatoire, conservé uniquement par le Planificateur de tâches)"
}

# ---------------------------------------------------------------- Installation
function Get-Release {
  Step "Téléchargement d'OlogicOS $Version"
  $file = "OlogicOS-$($Version.TrimStart('v')).tar.gz"
  $base = "https://github.com/$Repo/releases/download/$Version"
  $archive = Join-Path $Tmp $file
  Save-Download "$base/$file" $archive "Archive $file introuvable dans la release $Version."
  $sums = Join-Path $Tmp 'SHA256SUMS'
  Save-Download "$base/SHA256SUMS" $sums 'SHA256SUMS absent de la release : installation refusée.'
  $expected = $null
  foreach ($l in Get-Content -LiteralPath $sums) {
    if ($l -match '^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$' -and $Matches[2] -eq $file) { $expected = $Matches[1].ToLowerInvariant(); break }
  }
  if (-not $expected) { Die "Aucune somme SHA-256 pour $file : installation refusée." }
  if ((Get-FileSha256 $archive) -ne $expected) { Die 'Somme SHA-256 incorrecte : installation refusée.' }
  Ok 'Somme SHA-256 vérifiée'

  $listing = & tar.exe -tzf $archive
  if ($LASTEXITCODE -ne 0) { Die 'Archive illisible.' }
  if ($listing | Where-Object { $_ -match '^[/\\]|^[A-Za-z]:|(^|[/\\])\.\.([/\\]|$)' }) { Die 'Archive refusée : chemins dangereux.' }

  if (-not (Test-Path -LiteralPath $Dir)) { New-Item -ItemType Directory -Path $Dir | Out-Null; $script:CreatedDir = $true }
  if (-not $UseSystem -and $Mode -eq 'native') {
    # Hérité par tout ce qui sera créé ensuite dans le dossier (application, données, journaux).
    & icacls.exe $Dir /grant "${ServiceUser}:(OI)(CI)M" | Out-Null
    if ($LASTEXITCODE -ne 0) { Die "Droits sur $Dir impossibles à accorder à $ServiceUser." }
  }
  $script:Staging = Join-Path $Dir 'app.install'
  New-Item -ItemType Directory -Path $Staging | Out-Null
  Invoke-Native 'tar.exe' @('-xzf', $archive, '-C', $Staging, '--strip-components=1') 'Extraction de l''archive échouée.'
  if (-not (Test-Path -LiteralPath (Join-Path $Staging 'package.json'))) { Die 'Archive inattendue : package.json absent.' }
  Ok 'Archive extraite'
}

function Write-EnvFile {
  $lines = @("# Généré par scripts/install.ps1 - toutes les options : .env.example")
  if ($Role -eq 'satellite') {
    $lines += 'OLOGICOS_ROLE=satellite'
    $lines += "OLOGICOS_MASTER_URL='$MasterUrl'"
    if ($MasterFingerprint) { $lines += "OLOGICOS_MASTER_FINGERPRINT='$MasterFingerprint'" }
    $lines += "OLOGICOS_ENROLL_TOKEN='$EnrollToken'"
    if ($Mode -eq 'docker') { $lines += 'COMPOSE_PROJECT_NAME=ologicos-satellite' } else { $lines += 'NODE_ENV=production' }
  } elseif ($Mode -eq 'docker') {
    $lines += 'COMPOSE_PROJECT_NAME=ologicos'
    $lines += "OLOGICOS_PORT=$Port"
  } else {
    $lines += 'NODE_ENV=production'
    $lines += "PORT=$Port"
  }
  if ($MongoUri) { $lines += "MONGO_URI='$MongoUri'" }
  # UTF-8 sans BOM (le BOM casserait la première variable pour --env-file).
  [System.IO.File]::WriteAllText((Join-Path $Staging '.env'), (($lines -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
}

function Protect-EnvFile {
  # Équivalent du 0600 : SYSTEM et Administrateurs en contrôle total, le compte de service en lecture.
  $f = Join-Path $App '.env'
  $args_ = @($f, '/inheritance:r', '/grant:r', '*S-1-5-18:(F)', '*S-1-5-32-544:(F)')
  if (-not $UseSystem -and $Mode -eq 'native') { $args_ += "${ServiceUser}:(R)" }
  & icacls.exe @args_ | Out-Null
  if ($LASTEXITCODE -ne 0) { Die 'Droits du fichier .env impossibles à restreindre.' }
}

function Build-Local {
  Step 'Compilation (quelques minutes)'
  Push-Location $Staging
  try {
    if ($Role -eq 'satellite') {
      Invoke-Native 'npm.cmd' @('ci', '-w', '@ologicos/backend', '-w', '@ologicos/shared', '--include-workspace-root', '--omit=dev', '--no-audit', '--no-fund') 'La compilation a échoué (voir les messages ci-dessus).'
    } else {
      Invoke-Native 'npm.cmd' @('ci', '--include=dev', '--no-audit', '--no-fund') 'La compilation a échoué (voir les messages ci-dessus).'
      Invoke-Native 'npm.cmd' @('run', 'build') 'La compilation a échoué (voir les messages ci-dessus).'
      Invoke-Soft { & npm.cmd prune --omit=dev --no-audit --no-fund }
      if ($LASTEXITCODE -ne 0) { Warn 'npm prune ignoré' }
      if (-not (Test-Path -LiteralPath 'core\frontend\dist\index.html')) { Die 'La compilation n''a pas produit l''interface web.' }
    }
  } finally { Pop-Location }
  Ok 'Application compilée'
}

function Complete-App {
  Move-Item -LiteralPath $Staging -Destination $App
  $script:Staging = ''
  $script:CreatedDir = $false
}

function Start-Native {
  Step 'Tâche planifiée'
  $node = (Get-Command node).Source
  $logs = Join-Path $Dir 'logs'
  New-Item -ItemType Directory -Force -Path $logs | Out-Null
  $log = Join-Path $logs ($(if ($Role -eq 'satellite') { 'ologicos-satellite.log' } else { 'ologicos.log' }))
  # La boucle relance le serveur quel que soit son code de sortie (le Planificateur ne relance que sur code d'erreur).
  # Mises à jour automatiques : pendant la bascule des dossiers, l'updater crée <app>.updater\hold ; le lanceur attend alors
  # (max ~10 min) et ne garde AUCUN dossier courant dans l'application (sinon Windows interdit de la renommer).
  $cmd = Join-Path $Dir 'run.cmd'
  $content = @(
    '@echo off',
    'rem ologicos-hold : lanceur compatible avec les mises a jour automatiques',
    'cd /d "%~dp0"',
    ':loop',
    'set n=0',
    ':hold',
    "if not exist `"${App}.updater\hold`" goto run",
    'set /a n+=1',
    "if %n% GEQ 300 del `"${App}.updater\hold`" 2>nul",
    'timeout /t 2 /nobreak >nul',
    'goto hold',
    ':run',
    "cd /d `"$App`"",
    "`"$node`" --env-file-if-exists=`"$App\.env`" core\backend\src\server.js >> `"$log`" 2>&1",
    'cd /d "%~dp0"',
    'timeout /t 3 /nobreak >nul',
    'goto loop'
  ) -join "`r`n"
  [System.IO.File]::WriteAllText($cmd, $content + "`r`n", [System.Text.Encoding]::ASCII)

  $action = New-ScheduledTaskAction -Execute $env:ComSpec -Argument "/c `"$cmd`"" -WorkingDirectory $Dir
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  if ($UseSystem) {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -User 'NT AUTHORITY\SYSTEM' -RunLevel Highest `
      -Description "OlogicOS ($Role)" | Out-Null
  } else {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -User "$env:COMPUTERNAME\$ServiceUser" `
      -Password $script:ServicePassword -RunLevel Limited -Description "OlogicOS ($Role)" | Out-Null
  }
  $script:ServicePassword = $null
  Start-ScheduledTask -TaskName $TaskName
  Ok "Tâche « $TaskName » créée (démarrage automatique avec Windows) et lancée"
  if ($Role -eq 'master' -and $OpenFirewall) {
    try {
      New-NetFirewallRule -DisplayName "OlogicOS (TCP $Port)" -Direction Inbound -Protocol TCP -LocalPort ([int]$Port) -Action Allow -Profile Private,Domain | Out-Null
      Ok "Port $Port ouvert dans le pare-feu (profils Privé et Domaine)"
    } catch { Add-Deferred "Pare-feu : règle non créée ($($_.Exception.Message)). Ouvrez le port TCP $Port manuellement." }
  }
}

function Start-DockerStack {
  Step 'Construction et démarrage des conteneurs (quelques minutes)'
  Push-Location $App
  try {
    if ($Role -eq 'satellite') {
      $env:OLOGICOS_MASTER_URL = $MasterUrl; $env:OLOGICOS_MASTER_FINGERPRINT = $MasterFingerprint; $env:OLOGICOS_ENROLL_TOKEN = $EnrollToken
      Invoke-Soft { & docker compose -f docker-compose.satellite.yml up -d --build }
      if ($LASTEXITCODE -ne 0) { Die "docker compose a échoué. Après correction : cd $App ; docker compose -f docker-compose.satellite.yml up -d --build" }
    } else {
      Invoke-Soft { & docker compose up -d --build }
      if ($LASTEXITCODE -ne 0) { Die "docker compose a échoué. Après correction : cd $App ; docker compose up -d --build" }
    }
  } finally {
    Remove-Item Env:\OLOGICOS_MASTER_URL, Env:\OLOGICOS_MASTER_FINGERPRINT, Env:\OLOGICOS_ENROLL_TOKEN -ErrorAction SilentlyContinue
    Pop-Location
  }
  Ok 'Conteneurs démarrés'
}

# Satellite : pas de port local ; l'enrôlement réussi se voit au jeton de session écrit dans data\secrets\satellite.json.
function Wait-Enrolled {
  Step 'Enrôlement auprès de la console maître'
  for ($i = 0; $i -lt 45; $i++) {
    if ($Mode -eq 'docker') {
      Push-Location $App
      try { Invoke-Soft { & docker compose -f docker-compose.satellite.yml exec -T satellite test -s /data/ologicos/secrets/satellite.json *> $null }; $done = ($LASTEXITCODE -eq 0) } finally { Pop-Location }
    } else { $done = (Test-Path -LiteralPath (Join-Path $App 'data\secrets\satellite.json') -PathType Leaf) -and ((Get-Item (Join-Path $App 'data\secrets\satellite.json')).Length -gt 0) }
    if ($done) {
      # Le jeton d'enrôlement est consommé : on ne le garde pas sur le disque.
      if ($Mode -ne 'docker') {
        $envf = Join-Path $App '.env'
        $kept = Get-Content -LiteralPath $envf | Where-Object { $_ -notmatch '^OLOGICOS_ENROLL_TOKEN=' }
        [System.IO.File]::WriteAllText($envf, (($kept -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
      }
      Ok 'Satellite enrôlé : il apparaît « en ligne » dans la console maître'
      return $true
    }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Wait-Health {
  Step 'Contrôle de santé'
  for ($i = 0; $i -lt 60; $i++) {
    try {
      $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "http://127.0.0.1:$Port/api/health"
      if ($r.StatusCode -eq 200) { Ok "OlogicOS répond sur le port $Port"; return $true }
    } catch { }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Show-Summary {
  $ip = $null
  if ($script:IsWin) {
    $ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' } | Select-Object -First 1).IPAddress
  }
  if ($Mode -eq 'docker') {
    $sat = if ($Role -eq 'satellite') { ' -f docker-compose.satellite.yml' } else { '' }
    $svc = if ($Role -eq 'satellite') { 'satellite' } else { 'ologicos' }
    $logs = "cd $App ; docker compose$sat logs -f $svc"
    $restart = "cd $App ; docker compose$sat restart"
    $keys = 'volume Docker ologicos_ologicos_data (secrets/keys.json)'
  } else {
    $logs = "Get-Content -Wait -Tail 50 '$Dir\logs\" + $(if ($Role -eq 'satellite') { 'ologicos-satellite.log' } else { 'ologicos.log' }) + "'"
    $restart = "Stop-ScheduledTask $TaskName ; Start-ScheduledTask $TaskName"
    $keys = "$App\data\secrets\keys.json"
  }
  Write-Host ''
  if ($Role -eq 'satellite') {
    if ($script:Failed) { Write-Host "Satellite OlogicOS $Version installé, mais pas encore enrôlé." -ForegroundColor Yellow }
    else { Write-Host "Satellite OlogicOS $Version installé et enrôlé." -ForegroundColor Green }
    Write-Host "  Console maître       $MasterUrl"
    Write-Host "  Journaux             $logs"
    Write-Host "  Redémarrer           $restart"
    Write-Host ''
    Write-Host '  À sauvegarder :' -ForegroundColor Yellow -NoNewline
    Write-Host " $($keys -replace 'keys\.json', 'satellite.json')"
    Write-Host '  (contient le jeton de session du satellite ; en cas de perte, régénérez un jeton dans la console.)'
    return
  }
  $tokenFile = Join-Path $App 'data\secrets\setup-token'
  Write-Host "OlogicOS $Version est installé." -ForegroundColor Green
  Write-Host ''
  Write-Host "  Ouvrir               http://$(if ($ip) { $ip } else { 'localhost' }):$Port"
  if ($Mode -ne 'docker' -and (Test-Path -LiteralPath $tokenFile)) { Write-Host "  Jeton d'installation $((Get-Content -LiteralPath $tokenFile -Raw).Trim())" }
  elseif ($Mode -eq 'docker') { Write-Host "  Jeton d'installation cd $App ; docker compose logs ologicos | Select-String jeton" }
  else { Write-Host "  Jeton d'installation $tokenFile" }
  Write-Host "  Journaux             $logs"
  Write-Host "  Redémarrer           $restart"
  Write-Host ''
  Write-Host '  À sauvegarder :' -ForegroundColor Yellow -NoNewline
  Write-Host " $keys"
  Write-Host '  Sans cette clé, les secrets enregistrés en base sont irrécupérables.'
  if ($Mode -ne 'docker' -and -not $OpenFirewall) { Write-Host "  Accès depuis d'autres machines : relancez avec -OpenFirewall ou ouvrez le port $Port dans le pare-feu Windows." }
  Write-Host '  Les mises à jour automatiques ne sont pas prises en charge sous Windows : voir INSTALL.md.'
}

function Invoke-Cleanup {
  # Échec avant la mise en place de l'application : on retire uniquement ce que ce script a extrait.
  if ($script:Tmp -and (Test-Path -LiteralPath $script:Tmp)) { Remove-Item -LiteralPath $script:Tmp -Recurse -Force -ErrorAction SilentlyContinue }
  if ($script:Staging -and (Test-Path -LiteralPath $script:Staging)) {
    Remove-Item -LiteralPath $script:Staging -Recurse -Force -ErrorAction SilentlyContinue
    if ($script:CreatedDir) { Remove-Item -LiteralPath $script:Dir -Force -ErrorAction SilentlyContinue }
  }
}

function Main {
  if ($Help) { Show-Usage; return }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  Write-Host "Installation d'OlogicOS" -ForegroundColor White
  Select-Mode
  Test-Arguments
  Test-Preflight
  Resolve-Version
  try {
    if (-not $DryRun) { $script:Tmp = Join-Path ([IO.Path]::GetTempPath()) ("ologicos-" + [Guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $Tmp | Out-Null }

    if ($Mode -eq 'docker') { Initialize-Docker }
    else {
      Initialize-Node
      if ($Role -eq 'master') { Initialize-Mongo }
    }

    if ($DryRun) {
      Step '[dry-run] Étapes suivantes'
      Write-Host "  - télécharger OlogicOS-$($Version.TrimStart('v')).tar.gz depuis github.com/$Repo et vérifier son SHA-256"
      Write-Host "  - installer dans $App et écrire $App\.env (accès restreint)"
      if ($Mode -eq 'docker') { Write-Host "  - docker compose up -d --build (projet « ologicos », port $Port)" }
      else {
        Write-Host "  - $(if ($UseSystem) { 'tâche sous NT AUTHORITY\SYSTEM' } else { "créer le compte local $ServiceUser" })"
        Write-Host '  - npm ci + npm run build'
        Write-Host "  - créer et lancer la tâche planifiée « $TaskName » (démarrage avec Windows)"
      }
      if ($Role -eq 'satellite') { Write-Host "  - attendre l'enrôlement auprès de $MasterUrl (aucun port local)" } else { Write-Host "  - attendre http://127.0.0.1:$Port/api/health" }
      Write-Host ''
      Write-Host "Rien n'a été modifié."
      return
    }

    if ($Mode -eq 'native') { Initialize-ServiceAccount }
    Get-Release
    Write-EnvFile
    if ($Mode -eq 'native') { Build-Local }
    Complete-App
    Protect-EnvFile
    # L'application est en place : un échec à partir d'ici n'empêche pas d'afficher le résumé.
    try {
      if ($Mode -eq 'docker') { Start-DockerStack } else { Start-Native }
    } catch {
      $script:Failed = $true
      $retry = if ($Mode -eq 'docker') { '' } else { " Lancement manuel : $(Join-Path $Dir 'run.cmd')" }
      Add-Deferred "Démarrage impossible : $($_.Exception.Message)$retry"
    }

    if (-not $script:Failed) {
      if ($Role -eq 'satellite') {
        if (-not (Wait-Enrolled)) { $script:Failed = $true; Add-Deferred 'Satellite installé mais non enrôlé après 90 s : vérifiez l''URL du maître, le jeton (usage unique, régénérable dans la console) et les journaux du service.' }
      } elseif (-not (Wait-Health)) { $script:Failed = $true; Add-Deferred "OlogicOS est installé mais ne répond pas sur le port $Port après 2 minutes : consultez les journaux." }
    }
    Show-Summary
  } finally { Show-Deferred; Invoke-Cleanup }
}

# Tout est dans des fonctions : un téléchargement tronqué n'exécute rien.
try { Main } catch { Write-Host "  x $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
if ($script:Failed) { exit 1 }
