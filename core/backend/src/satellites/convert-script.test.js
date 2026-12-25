// `install.sh --convert-secondary` exécuté pour de vrai dans un dossier jetable ; systemctl, npm, runuser, docker… sont des doublures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/install.sh', import.meta.url));
const TOKEN = 'olsat_abc123.SECRETSECRET';

/** Installation factice. `health` : l'agent se reconnecte-t-il quand il tourne avec le rôle `secondary` ? */
function sandbox(t, { mode = 'systemd', health = true, buildFails = false, role = 'satellite' } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'olconv-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'inst/app'); const bin = path.join(root, 'bin'); const calls = path.join(root, 'calls'); const vol = path.join(root, 'vol');
  const data = mode === 'docker' ? vol : path.join(app, 'data');
  for (const d of [app, bin, path.join(data, 'secrets'), path.join(app, 'modules-pro/x'), path.join(app, 'node_modules/old')]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(app, 'package.json'), '{\n  "name": "ologicos",\n  "version": "1.2.3"\n}\n');
  writeFileSync(path.join(app, 'modules-pro/x/package.json'), '{}');
  writeFileSync(path.join(app, '.env'), `OLOGICOS_ROLE=${role}\nOLOGICOS_SATELLITE_PORT=39472\nOLOGICOS_MASTER_URL='https://m:3001'\n${mode === 'docker' ? 'COMPOSE_PROJECT_NAME=ologicos-satellite' : 'NODE_ENV=production'}\n${mode === 'pm2' ? 'UPDATER_RESTART=pm2\n' : ''}`);
  writeFileSync(path.join(data, 'secrets/satellite.json'), JSON.stringify({ token: TOKEN })); writeFileSync(calls, '');
  const stub = (name, body) => { writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  const up = `if grep -q "ROLE=satellite" "${app}/.env" || ${health}; then echo "{\\"connected\\":true,\\"at\\":\\"$(date -u -d '+5 sec' +%FT%TZ)\\"}" > "${data}/health.json"; else echo '{"connected":false}' > "${data}/health.json"; fi`;
  stub('id', 'if [ "$1" = -u ]; then echo 0; else exec /usr/bin/id "$@"; fi');
  stub('chown', 'exit 0'); stub('stat', 'echo ologicos');
  stub('runuser', 'while [ "$1" != -- ]; do shift; done; shift; [ "$1" = env ] && shift; [ "$1" = -i ] && shift; exec env "$@"');
  stub('npm', `echo "npm $*" >> "${calls}"; case "$*" in "run build") ${buildFails ? 'exit 1' : 'mkdir -p core/frontend/dist && echo ok > core/frontend/dist/index.html'};; esac`);
  stub('pm2', `echo "pm2 $*" >> "${calls}"; if [ "$1" = restart ]; then ${up}; fi`);
  stub('systemctl', mode !== 'systemd' ? 'exit 0' : `case "$*" in *WorkingDirectory*) echo "${app}";; *"-p User"*) echo ologicos;; *ExecStart*) echo "{ path=${bin}/node ; argv[]=x }";;
    start*) echo "$*" >> "${calls}"; ${up};; stop*) echo "$*" >> "${calls}";; esac`);
  stub('docker', `echo "docker $*" >> "${calls}"; case "$*" in *"exec -T satellite grep"*) grep -oE 'olsat_[A-Za-z0-9]+[.]' "${vol}/secrets/satellite.json";; *"exec -T satellite sed"*) echo 1.2.3;;
    *"exec -T satellite cat"*) cat "${vol}/health.json";; *"up -d"*) ${up};; *" build"*) ${buildFails ? 'exit 1' : ':'};; esac`);
  symlinkSync(process.execPath, path.join(bin, 'node'));
  stub('df', 'echo h; echo "x 1 1 9000000 1% /"');
  const run = (...extra) => new Promise((resolve) => {
    execFile('bash', [SCRIPT, '--convert-secondary', '--satellite-id', 'abc123', '--dir', path.join(root, 'inst'), '--port', '39471', '-y', ...extra], { env: { PATH: `${bin}:/usr/sbin:/usr/bin:/sbin:/bin`, HOME: root, OLOGICOS_CONVERT_POLL_S: '0.05' }, timeout: 60_000 },
      (e, stdout, stderr) => resolve({ code: e ? e.code : 0, out: stdout + stderr }));
  });
  return { app, data, run, env: () => readFileSync(path.join(app, '.env'), 'utf8'), calls: () => readFileSync(calls, 'utf8'), siblings: () => readdirSync(path.join(root, 'inst')).filter((f) => f !== '.npm') };
}
const skip = process.platform !== 'linux' && 'Linux seulement';

for (const mode of ['systemd', 'pm2']) {
  test(`conversion ${mode} : rôle, port, interface compilée, données et modules conservés`, { skip }, async (t) => {
    const s = sandbox(t, { mode }); const r = await s.run(); assert.equal(r.code, 0, r.out);
    assert.match(s.env(), /^OLOGICOS_ROLE=secondary$/m); assert.match(s.env(), /^PORT=39471$/m); assert.doesNotMatch(s.env(), /ROLE=satellite/); assert.match(s.env(), /MASTER_URL='https:\/\/m:3001'/);
    assert.match(readFileSync(path.join(s.data, 'secrets/satellite.json'), 'utf8'), /olsat_abc123/);
    assert.ok(existsSync(path.join(s.app, 'core/frontend/dist/index.html'))); assert.ok(existsSync(path.join(s.app, 'modules-pro/x/package.json')));
    assert.deepEqual(s.siblings(), ['app']); assert.doesNotMatch(r.out, /SECRETSECRET/);
  });
}

test('conversion sans reconnexion : retour arrière, code 24, installation d\'origine intacte', { skip }, async (t) => {
  for (const mode of ['systemd', 'docker']) {
    const s = sandbox(t, { mode, health: false }); const before = s.env(); const r = await s.run();
    assert.equal(r.code, 24, r.out); assert.equal(s.env(), before); assert.deepEqual(s.siblings(), ['app']);
    assert.match(readFileSync(path.join(s.data, 'secrets/satellite.json'), 'utf8'), /olsat_abc123/); assert.ok(existsSync(path.join(s.app, 'node_modules/old')));
    assert.match(readFileSync(path.join(s.data, 'health.json'), 'utf8'), /"connected":true/); // l'ancien satellite a redémarré
  }
});

test('compilation échouée : satellite jamais arrêté', { skip }, async (t) => {
  const s = sandbox(t, { buildFails: true }); const before = s.env(); const r = await s.run();
  assert.equal(r.code, 1, r.out); assert.equal(s.env(), before); assert.doesNotMatch(s.calls(), /^stop/m); assert.deepEqual(s.siblings(), ['app']);
});

test('conversion Docker Compose : image avant l\'arrêt, build de modules mis de côté, deux fichiers Compose', { skip }, async (t) => {
  const s = sandbox(t, { mode: 'docker' }); const r = await s.run(); assert.equal(r.code, 0, r.out);
  assert.match(s.env(), /^OLOGICOS_PORT=39471$/m); const c = s.calls();
  assert.ok(c.indexOf(' build') < c.indexOf(' stop') && c.indexOf(' stop') < c.indexOf('active.json.satellite') && c.indexOf('active.json.satellite') < c.indexOf('up -d'), c);
  assert.match(c, /-f docker-compose\.satellite\.yml -f docker-compose\.secondary\.yml up -d/);
});

test('refus sans rien toucher : autre machine (20), introuvable (21), port occupé (23), simulation ; déjà secondary = succès', { skip }, async (t) => {
  const s = sandbox(t); const before = s.env();
  assert.equal((await s.run('--satellite-id', 'autre')).code, 20);
  const none = sandbox(t, { mode: 'pm2' }); rmSync(path.join(none.app, '.env')); assert.equal((await none.run()).code, 21);
  const net = await import('node:net'); const srv = net.createServer().listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r)); t.after(() => srv.close());
  assert.equal((await s.run('--port', String(srv.address().port))).code, 23);
  const dry = await s.run('--dry-run'); assert.equal(dry.code, 0, dry.out); assert.match(dry.out, /dry-run/);
  assert.equal(s.env(), before); assert.equal(s.calls(), ''); assert.deepEqual(s.siblings(), ['app']);
  const done = sandbox(t, { role: 'secondary' }); const r = await done.run(); assert.equal(r.code, 0); assert.match(r.out, /rien à faire/); assert.equal(done.calls(), '');
});
