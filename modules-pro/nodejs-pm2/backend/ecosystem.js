// Paramètres PM2 d'une application et génération de `ecosystem.config.cjs`.
import { PmError, relPath, scriptName, envKey, persistentDirs } from './validate.js';

const bad = (d) => { throw new PmError('invalid_settings', d); };
const int = (v, lo, hi, d) => { if (v === undefined || v === null || v === '') return d; const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) bad(); return n; };
const strList = (v, max) => { if (v === undefined) return []; if (!Array.isArray(v) || v.length > max || v.some((s) => typeof s !== 'string' || !s || s.length > 500 || /[\0\n]/.test(s))) bad(); return v; };
const SENSITIVE = /PASS|SECRET|TOKEN|PRIVATE|API_?KEY|CREDENTIAL/i;

export function normSettings(s = {}) {
  const type = s.type === 'npm' ? 'npm' : 'script';
  const entry = type === 'npm' ? scriptName(s.entry ?? 'start') : relPath(s.entry ?? 'index.js', 'invalid_entry');
  const execMode = s.execMode === 'cluster' ? 'cluster' : 'fork';
  if (execMode === 'cluster' && type === 'npm') throw new PmError('cluster_needs_script');
  const instances = execMode !== 'cluster' ? 1 : s.instances === 'max' ? 'max' : int(s.instances, 1, 64, 2);
  if (s.maxMemoryRestart && !/^\d{1,5}[MG]$/.test(s.maxMemoryRestart)) bad('maxMemoryRestart');
  if (s.cronRestart && !/^[0-9*/,\- ]{9,60}$/.test(s.cronRestart)) bad('cronRestart');
  const env = s.env ?? {};
  if (typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length > 30) bad('env');
  for (const [k, v] of Object.entries(env)) {
    envKey(k);
    if (typeof v !== 'string' || v.length > 500 || /[\0\n]/.test(v)) bad('env');
    if (SENSITIVE.test(k)) throw new PmError('secret_in_env'); // les secrets vont dans le .env
  }
  return {
    type, entry, execMode, instances, port: int(s.port, 1, 65535, null),
    args: strList(s.args, 20), nodeArgs: strList(s.nodeArgs, 20),
    maxMemoryRestart: s.maxMemoryRestart || null, autorestart: s.autorestart !== false,
    maxRestarts: int(s.maxRestarts, 0, 1000, 16), restartDelay: int(s.restartDelay, 0, 600_000, 0),
    cronRestart: s.cronRestart || null, env,
    loadDotenv: s.loadDotenv === true && type === 'script',
    buildScript: s.buildScript ? scriptName(s.buildScript) : null,
    persistent: persistentDirs(s.persistent),
    healthDelaySec: int(s.healthDelaySec, 2, 120, 8),
  };
}

/** Réglages par défaut déduits de `package.json` au premier déploiement. */
export function detectSettings(pkg = {}) {
  const start = pkg.scripts?.start;
  const m = /^node\s+([A-Za-z0-9_./-]+)$/.exec(String(start ?? '').trim());
  if (m && !m[1].includes('..') && !m[1].startsWith('/')) return normSettings({ entry: m[1] });
  if (start) return normSettings({ type: 'npm', entry: 'start' });
  return normSettings({ entry: typeof pkg.main === 'string' && /^(\.\/)?[A-Za-z0-9_/-][A-Za-z0-9_./-]*$/.test(pkg.main) && !pkg.main.includes('..') ? pkg.main : 'index.js' });
}

export function buildEcosystem(name, settings, appDir) {
  const s = settings;
  const npm = s.type === 'npm';
  const nodeArgs = [...(s.loadDotenv ? [`--env-file=${appDir}/shared/.env`] : []), ...s.nodeArgs];
  const app = {
    name, cwd: `${appDir}/current`,
    script: npm ? 'npm' : s.entry,
    args: npm ? ['run', s.entry, ...(s.args.length ? ['--', ...s.args] : [])] : s.args,
    exec_mode: s.execMode, instances: s.instances,
    ...(nodeArgs.length && !npm ? { node_args: nodeArgs } : {}),
    ...(s.maxMemoryRestart ? { max_memory_restart: s.maxMemoryRestart } : {}),
    autorestart: s.autorestart, max_restarts: s.maxRestarts, restart_delay: s.restartDelay,
    ...(s.cronRestart ? { cron_restart: s.cronRestart } : {}),
    watch: false, merge_logs: true, time: true, env: { ...s.env, ...(s.port ? { PORT: String(s.port) } : {}) },
  };
  return `// Généré par OlogicOS : modifiez les paramètres depuis le module.\nmodule.exports = ${JSON.stringify({ apps: [app] }, null, 2)};\n`;
}

/** Un `reload` n'applique ni le script, ni le mode, ni le nombre d'instances, ni les arguments : ces changements imposent delete + start. */
export const signature = (s) => JSON.stringify([s.type, s.entry, s.execMode, s.instances, s.args, s.nodeArgs, s.loadDotenv, s.maxMemoryRestart, s.autorestart, s.maxRestarts, s.restartDelay, s.cronRestart, s.env, s.port]);
