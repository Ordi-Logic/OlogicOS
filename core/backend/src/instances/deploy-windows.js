/**
 * Installation d'une application sur un hôte Windows : construit les scripts PowerShell et interprète leur résultat.
 * Le transport (WinRM ou SSH) appartient au module qui déclare `federation.windowsExec` ; le cœur ne le connaît pas.
 * Chaque script rend UNE ligne `OLOGICOS:<sortie en base64>:<code>:<redémarrage>` : insensible à l'encodage et au transport.
 */
import { DeployError } from '../deploy-common.js';
import { render } from './deploy-render.js';

/** Littéral PowerShell. Les apostrophes typographiques délimitent aussi une chaîne : toutes sont doublées. */
export const psq = (s) => `'${String(s).replace(/['‘’‚‛]/g, '$&$&')}'`;

const RESULT = /OLOGICOS:([A-Za-z0-9+/=]*):(\d{1,5}):([01])/;
const REFUSALS = { 14: 'ADMIN_REQUIRED', 15: 'ALREADY_DEPLOYED', 18: 'PORT_IN_USE', 20: 'CHECKSUM_MISMATCH', 21: 'DOWNLOAD_FAILED' };

/** Un argument d'installateur, protégé pour la ligne de commande Windows (`NOM="valeur avec espace"` pour une propriété MSI). */
export function winArg(a) {
  const s = String(a);
  if (/["\r\n]/.test(s)) throw new DeployError('RECIPE_INVALID', 500);
  if (s && !/\s/.test(s)) return s;
  const m = /^([A-Za-z0-9_]+=)(.*)$/.exec(s);
  // Une barre oblique inverse finale échapperait le guillemet fermant.
  const quoted = (v) => `"${v.replace(/\\+$/, '$&$&')}"`;
  return m ? m[1] + quoted(m[2]) : quoted(s);
}

const wrap = (body) => `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:olCode = 0; $script:olReboot = 0
$olOut = & {
  try {
${body}
  } catch { if ($script:olCode -eq 0) { $script:olCode = 1 }; 'erreur : ' + $_.Exception.Message }
} | Out-String -Width 250
if ($olOut.Length -gt 12000) { $olOut = $olOut.Substring($olOut.Length - 12000) }
'OLOGICOS:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($olOut)) + ':' + $script:olCode + ':' + $script:olReboot
`;
const fail = (code, message) => `$script:olCode = ${code}; throw ${psq(message)}`;

export function prerequisitesScript(w, ports) {
  return wrap([
    `$id = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())`,
    `if (-not $id.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { ${fail(14, 'compte administrateur requis')} }`,
    ...(w.detect ?? []).map((s) => `if (Get-Service -Name ${psq(s)} -ErrorAction SilentlyContinue) { ${fail(15, 'service déjà présent')} }`),
    ...ports.map((p) => `if (Get-NetTCPConnection -State Listen -LocalPort ${Number(p)} -ErrorAction SilentlyContinue) { ${fail(18, 'port occupé')} }`),
  ].join('\n'));
}

export function installScript(w, vars, { name, ports }) {
  const lines = [];
  const i = w.installer;
  if (i) {
    const args = (i.args ?? []).map((a) => winArg(render(a, vars))).join(' ');
    lines.push(
      `[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12`,
      `$olDir = Join-Path $env:TEMP ('ologicos-' + [guid]::NewGuid().ToString('N'))`,
      `New-Item -ItemType Directory -Path $olDir | Out-Null`,
      'try {',
      `$olFile = Join-Path $olDir 'setup.${i.type}'`,
      `try { Invoke-WebRequest -UseBasicParsing -Uri ${psq(i.url)} -OutFile $olFile } catch { ${fail(21, 'téléchargement impossible')} }`,
      `if ((Get-FileHash -LiteralPath $olFile -Algorithm SHA256).Hash -ne ${psq(i.sha256.toUpperCase())}) { ${fail(20, 'empreinte SHA-256 inattendue')} }`,
      `'installateur vérifié'`,
      i.type === 'msi'
        ? `$olProc = Start-Process -FilePath 'msiexec.exe' -ArgumentList ('/i "' + $olFile + '" /qn /norestart ' + ${psq(args)}) -Wait -PassThru`
        : `$olProc = Start-Process -FilePath $olFile ${args ? `-ArgumentList ${psq(args)} ` : ''}-Wait -PassThru`,
      `if (@(3010, 1641) -contains $olProc.ExitCode) { $script:olReboot = 1 } elseif ($olProc.ExitCode -ne 0) { throw ('installateur : code ' + $olProc.ExitCode) }`,
      `} finally { Remove-Item -LiteralPath $olDir -Recurse -Force -ErrorAction SilentlyContinue }`,
    );
  }
  for (const s of w.services ?? []) lines.push(`Set-Service -Name ${psq(s)} -StartupType Automatic`, `Start-Service -Name ${psq(s)}`);
  for (const p of ports) lines.push(`New-NetFirewallRule -DisplayName ${psq(`OlogicOS - ${name} (${Number(p)})`)} -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${Number(p)} | Out-Null`);
  for (const l of w.setup ?? []) {
    lines.push('$global:LASTEXITCODE = 0', `& {\n${render(l, vars, { quote: psq })}\n}`, `if ($global:LASTEXITCODE -ne 0) { throw ('configuration : code ' + $global:LASTEXITCODE) }`);
  }
  return wrap(lines.join('\n'));
}

export function parseResult(text) {
  const m = RESULT.exec(String(text ?? ''));
  if (!m) return null;
  return { output: Buffer.from(m[1], 'base64').toString('utf8'), code: Number(m[2]), reboot: m[3] === '1' };
}

export function createWindowsSteps({ registry, instances, installTimeoutMs, visible }) {
  const providers = () => [...registry.values()].filter((e) => e.status === 'loaded' && e.manifest?.federation?.windowsExec && e.handlers?.windowsExecutor);

  async function targets({ user = null } = {}) {
    const out = [];
    for (const { moduleId } of providers()) {
      for (const i of await instances.list({ moduleId })) {
        if (i.enabled !== false && visible(user, moduleId, i)) out.push({ kind: 'windows', instanceId: String(i._id ?? i.id), name: i.name, host: i.config?.host ?? null, module: moduleId });
      }
    }
    return out;
  }

  /** Retourne { reboot }. Lève un code générique ; la sortie va au journal (expurgé). */
  async function deploy({ target, recipe, vars, values, name, step, jlog }) {
    const inst = await instances.get(target.instanceId).catch(() => null);
    const executor = inst && providers().find((e) => e.moduleId === inst.moduleId)?.handlers.windowsExecutor;
    if (!executor) throw new DeployError('NOT_FOUND', 404);
    const w = recipe.windows;
    const run = async (label, script, timeoutMs, fallback) => {
      let text;
      try { text = await executor.run(target.instanceId, script, { timeoutMs }); }
      catch (e) { jlog.add(`${label} : ${String(e?.code ?? 'ERROR')}\n`); throw new DeployError(['AUTH', 'SSH_AUTH'].includes(e?.code) ? 'WINDOWS_AUTH' : 'WINDOWS_UNREACHABLE', 502); }
      const r = parseResult(text);
      if (!r) throw new DeployError(fallback, 502);
      jlog.add(r.output); jlog.flush(); jlog.add(`[${label} code ${r.code}]\n`);
      if (r.code !== 0) throw new DeployError(REFUSALS[r.code] ?? fallback, r.code < 20 ? 409 : 502);
      return r;
    };
    const portOf = (k) => { const n = Number(values[k]); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new DeployError('RECIPE_INVALID', 500); return n; };
    const open = (w.openPorts ?? []).map(portOf);
    const listen = [...new Set([...open, ...(w.ready?.portKey ? [portOf(w.ready.portKey)] : [])])];
    step('prerequisites', 10);
    await run('prérequis', prerequisitesScript(w, listen), 60_000, 'PREREQUISITES_FAILED');
    step('install', 35);
    const r = await run('installation', installScript(w, vars, { name, ports: open }), installTimeoutMs, 'INSTALL_FAILED');
    return { reboot: r.reboot };
  }

  return { targets, deploy };
}
