// Corps des fonctions PowerShell de mise à jour et de redémarrage, pour le transport SSH (en WinRM, elles sont définies
// sur l'hôte par le script JEA). Copie de ceux de ui/jeaScript.ts : un test vérifie que les deux sont identiques.
export const FUNCTIONS = {
  'Get-OlogicWindowsUpdates': `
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
`,
  'Install-OlogicWindowsUpdates': `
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
`,
  'Restart-OlogicComputer': `
& "$env:SystemRoot\\System32\\shutdown.exe" /r /f /t 15 /d p:0:0 /c 'OlogicOS'
if ($LASTEXITCODE -ne 0) { throw 'OlogicRebootFailed' }
@{ scheduled = $true; delaySec = 15 } | ConvertTo-Json -Compress
`,
};

/** Une ligne (`powershell -Command -` lit stdin ligne à ligne) qui définit la fonction dans la session. Contenu constant. */
export const defineLine = (name) => `. ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(`function ${name} {${FUNCTIONS[name]}}`, 'utf8').toString('base64')}'))))`;
