// Actions à la demande : liste des services, démarrage/arrêt/redémarrage, test de connexion.
import { runSections, transportOf, parseJson, buildSnapshot } from './collector.js';
import { SECTIONS, SERVICE_SECTIONS, EXPECTED_ERRORS, serviceActionSections } from './telemetryScript.js';
import { normConfig, checkService, WinError } from './validate.js';

export async function listServices(ctx, cfg) {
  const sec = await runSections(ctx, cfg, SERVICE_SECTIONS, { timeoutMs: 30_000 });
  const rows = parseJson(sec.services.text);
  if (!rows.length && sec.services.errors.length) throw new WinError('COLLECT_DENIED');
  const monitored = new Set(cfg.monitoredServices.map((s) => s.toLowerCase()));
  return rows.map((s) => ({ name: String(s.Name ?? ''), displayName: s.DisplayName ?? null, state: s.State ?? null, startMode: s.StartMode ?? null, account: s.StartName ?? null, monitored: monitored.has(String(s.Name ?? '').toLowerCase()) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function serviceAction(ctx, cfg, name, action) {
  checkService(name, action);
  const sec = await runSections(ctx, cfg, serviceActionSections(name, action), { timeoutMs: 90_000 });
  if (sec.action.errors.length) {
    const e = sec.action.errors.join(' ');
    throw new WinError(/NoServiceFound/i.test(e) ? 'NOT_FOUND' : /CommandNotFound|ParameterArgumentValidation|NamedParameterNotFound|AccessDenied/i.test(e) ? 'COLLECT_DENIED' : 'SERVICE_ACTION_FAILED');
  }
  let state = null;
  try { state = parseJson(sec.state.text)[0]?.State ?? null; } catch { /* l'action a réussi ; état inconnu */ }
  return { ok: true, service: name, action, state };
}

const safeId = (e) => String(e).replace(/[^\w.,: -]/g, '').slice(0, 160);

/**
 * Rejoue la sonde étage par étage (lecture seule) pour nommer la cmdlet en cause.
 * Seuls les identifiants d'erreur PowerShell sortent, jamais les messages ni la sortie de l'hôte.
 */
async function diagnose(ctx, cfg) {
  const { commands } = SECTIONS.find((s) => s.key === 'os');
  const stages = commands.map((_, i) => ({ key: `stage${i}`, commands: commands.slice(0, i + 1) }));
  const where = cfg.transport === 'ssh' ? 'ssh' : `winrm ${cfg.winrm.configurationName || 'Microsoft.PowerShell'}`;
  try {
    const sec = await runSections(ctx, cfg, stages, { timeoutMs: 30_000 });
    return [where, ...stages.map((s, i) => {
      const r = sec[s.key];
      const result = r.errors.length ? r.errors.map(safeId).join(' + ') : r.text.trim() ? 'OK' : 'OK (no output)';
      return `${i ? '| ' : ''}${commands[i].name} -> ${result}`;
    })].join('\n');
  } catch (e) { return `${where}\ndiagnostic -> ${safeId(e.code ?? 'error')}`; }
}

/** Sections en erreur alors que la connexion fonctionne : « section -> identifiants ». */
function sectionFailures(sec) {
  return SECTIONS.flatMap(({ key }) => {
    const errors = (sec[key]?.errors ?? []).filter((e) => !EXPECTED_ERRORS[key]?.test(e));
    return errors.length ? [`${key} -> ${errors.map(safeId).join(' + ')}`] : [];
  }).join('\n');
}

/** Le test de connexion exécute la collecte complète : un droit JEA manquant se voit ici, pas au premier cycle. */
export async function probe(raw, ctx) {
  const cfg = normConfig(raw);
  const started = Date.now();
  const sec = await runSections(ctx, cfg, SECTIONS, { timeoutMs: 60_000 });
  let snap;
  try { snap = buildSnapshot(sec, cfg, Date.now()); } catch (e) {
    if (!['COLLECT_DENIED', 'PROTOCOL'].includes(e.code)) throw e;
    return { ok: false, error: e.code, detail: await diagnose(ctx, cfg) };
  }
  const detail = sectionFailures(sec);
  return { ok: true, ...(detail ? { detail } : {}), hostname: snap.hostname, os: snap.os.name, build: snap.os.build, ms: Date.now() - started, fingerprint: await transportOf(cfg).fingerprint(ctx, cfg) };
}
