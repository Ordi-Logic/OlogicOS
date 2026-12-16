// Transport OpenSSH pour Windows : les mêmes sections, rendues en PowerShell et transmises par stdin
// (aucune limite de longueur de ligne de commande, rien de variable dans la commande elle-même).
import { renderScript, MARK } from './telemetryScript.js';
import { WinError } from './validate.js';

export const COMMAND = 'powershell.exe -NoLogo -NoProfile -NonInteractive -Command -';

export function parseSections(stdout, sections) {
  const known = new Set(sections.map((s) => s.key));
  const out = Object.fromEntries(sections.map((s) => [s.key, { text: '', errors: [] }]));
  const seen = new Set();
  let current = null; let ended = false;
  for (const line of String(stdout).split(/\r?\n/)) {
    if (line.startsWith(MARK)) {
      const rest = line.slice(MARK.length); const i = rest.indexOf(':');
      const key = rest.slice(0, i);
      if (key === 'end') { ended = true; current = null; continue; }
      current = known.has(key) ? key : null;
      if (current) { seen.add(current); out[current].errors = rest.slice(i + 1).split('|').filter(Boolean); }
    } else if (current) out[current].text += line;
  }
  if (!ended) throw new WinError('PROTOCOL');
  // Une erreur fatale interrompt la ligne avant son marqueur : ne pas la confondre avec une sortie vide.
  for (const k of known) if (!seen.has(k)) out[k].errors = ['SectionMissing'];
  return out;
}

export async function runSections(ctx, cfg, sections, { timeoutMs = 60_000 } = {}) {
  const r = await ctx.connectors.ssh.exec(
    { host: cfg.host, port: cfg.ssh.port, username: cfg.username, password: cfg.password, privateKey: cfg.privateKey, hostKeySha256: cfg.ssh.hostKeySha256 },
    COMMAND, { timeoutMs, stdin: renderScript(sections), maxBytes: 4 * 1024 * 1024 },
  );
  if (r.truncated) throw new WinError('TOO_LARGE');
  return parseSections(r.stdout, sections);
}

export async function fingerprint(ctx, cfg) {
  return ctx.connectors.ssh.hostKey({ host: cfg.host, port: cfg.ssh.port }).then((k) => k.sha256, () => null);
}
