import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { classify, isEligible, pickLatest, inWindow, isValidTag } from './semver.js';
import { listReleases } from './github.js';
import { expectedChecksum, carryOver, downloadFile, dirsFor } from './strategies/standalone.js';
import { createUpdater } from './index.js';
import { createHistory } from './history.js';
import { createState } from './state.js';
import { createSettingsService } from '../system/settings.js';
import { createCrypto } from '../crypto/index.js';
import { loadConfig } from '../config/env.js';
import { memoryRepos } from '../test-helpers.js';
import { CORE_TOOLS } from '../mcp/runtime.js';

delete process.env.INVOCATION_ID; // le pipeline est testé avec un chien de garde détaché ; systemd est couvert par watchdog.test.js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(100); } throw new Error('timeout'); };

test('SemVer : classification, politiques auto (majeur jamais sans auto-all), tags stricts', () => {
  assert.equal(classify('0.2.0', '0.2.1'), 'patch');
  assert.equal(classify('0.2.0', '0.3.0'), 'minor');
  assert.equal(classify('0.2.0', '1.0.0'), 'major');
  assert.equal(classify('0.2.0', '0.2.0'), null);
  assert.equal(classify('1.0.0', '0.9.0'), null);
  assert.deepEqual(['manual', 'auto-patch', 'auto-minor', 'auto-all'].map((m) => ['patch', 'minor', 'major'].map((k) => isEligible(m, k))),
    [[false, false, false], [true, false, false], [true, true, false], [true, true, true]]);
  assert.ok(isValidTag('v1.2.3') && isValidTag('1.2.3-rc.1'));
  for (const bad of ['v1.2', '1.2.3; rm -rf /', '../v1.0.0', '', 'v1.2.3 ', null]) assert.equal(isValidTag(bad), false, String(bad));
});

test('canal stable : ignore drafts et pré-releases, retient la plus haute version', () => {
  const rels = [{ tag_name: 'v0.9.0', prerelease: true }, { tag_name: 'v0.3.0' }, { tag_name: 'v0.4.0', draft: true }, { tag_name: 'v0.2.5' }, { tag_name: 'nope' }];
  assert.equal(pickLatest(rels, { channel: 'stable', current: '0.2.0' }).version, '0.3.0');
  assert.equal(pickLatest(rels, { channel: 'prerelease', current: '0.2.0' }).version, '0.9.0');
  assert.equal(pickLatest(rels, { channel: 'stable', current: '0.3.0' }), null);
});

test('fenêtre de maintenance : passage de minuit et fuseau', () => {
  const w = { enabled: true, startHour: 22, endHour: 5 };
  assert.equal(inWindow(w, new Date('2026-01-01T23:30:00Z'), 'UTC'), true);
  assert.equal(inWindow(w, new Date('2026-01-01T04:59:00Z'), 'UTC'), true);
  assert.equal(inWindow(w, new Date('2026-01-01T12:00:00Z'), 'UTC'), false);
  assert.equal(inWindow({ enabled: true, startHour: 2, endHour: 5 }, new Date('2026-01-01T07:00:00Z'), 'America/Toronto'), true); // 02:00 locale
  assert.equal(inWindow({ enabled: false, startHour: 2, endHour: 5 }, new Date('2026-01-01T12:00:00Z'), 'UTC'), true);
});

test('dossiers de bascule : frères de la racine, même avec un / final', () => {
  const want = { staging: '/opt/o/app.staging', previous: '/opt/o/app.previous', stateDir: '/opt/o/app.updater' };
  assert.deepEqual(dirsFor('/opt/o/app/'), want);
  assert.deepEqual(dirsFor('/opt/o/app'), want);
});

test('checksum : formats SHA256SUMS et fichier seul', () => {
  const h = 'a'.repeat(64);
  assert.equal(expectedChecksum(`${h}  other.tgz\n${'b'.repeat(64)} *rel.tar.gz\n`, 'rel.tar.gz'), 'b'.repeat(64));
  assert.equal(expectedChecksum(`${h}\n`, 'rel.tar.gz'), h);
  assert.equal(expectedChecksum('garbage', 'rel.tar.gz'), null);
});

test('outils MCP : lecture seule / destructif déclarés (pas de clé « dangerous »)', () => {
  const chk = CORE_TOOLS.find((t) => t.name === 'core_check_system_updates');
  const trg = CORE_TOOLS.find((t) => t.name === 'core_trigger_system_update');
  assert.equal(chk.readOnly, true); assert.equal(trg.destructive, true); assert.equal(trg.readOnly, false);
  assert.equal('dangerous' in trg, false);
});

// --- Faux GitHub ---
function fakeGithub({ releases, tarball, status = 200, headers = {} }) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    calls.push({ url: req.url, auth: req.headers.authorization, ua: req.headers['user-agent'], accept: req.headers.accept });
    if (req.url.startsWith('/repos/o/r/releases')) { res.writeHead(status, { 'content-type': 'application/json', ...headers }); return res.end(JSON.stringify(status === 200 ? releases(srv.base) : {})); }
    if (req.url.startsWith('/tarball/') || req.url === '/assets/release.tar.gz') { res.writeHead(200); return res.end(tarball); }
    if (req.url === '/assets/SHA256SUMS') { res.writeHead(200); return res.end(`${createHash('sha256').update(tarball).digest('hex')}  release.tar.gz\n`); }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => { srv.base = `http://127.0.0.1:${srv.address().port}`; srv.calls = calls; r(srv); }));
}

test('GitHub : en-têtes requis, jeton envoyé, codes génériques (404, 401, rate-limit)', async () => {
  const ok = await fakeGithub({ releases: () => [{ tag_name: 'v1.0.0' }] });
  assert.equal((await listReleases({ repo: 'o/r', token: 'tok', base: ok.base })).length, 1);
  assert.equal(ok.calls[0].auth, 'Bearer tok'); assert.equal(ok.calls[0].ua, 'OlogicOS-Updater'); assert.equal(ok.calls[0].accept, 'application/vnd.github+json');
  ok.closeAllConnections(); ok.close();
  for (const [status, headers, code] of [[404, {}, 'NOT_FOUND'], [401, {}, 'AUTH'], [403, { 'x-ratelimit-remaining': '0' }, 'RATE_LIMIT'], [500, {}, 'UPSTREAM']]) {
    const s = await fakeGithub({ releases: () => [], status, headers });
    await assert.rejects(listReleases({ repo: 'o/r', token: 'secret-token', base: s.base }), (e) => e.code === code && !String(e.message).includes('secret-token'));
    s.closeAllConnections(); s.close();
  }
  await assert.rejects(listReleases({ repo: 'o/r; evil', base: 'http://x' }), (e) => e.code === 'REPO_INVALID');
});

// --- Pipeline complet sur un arbre temporaire ---
function makeTree(version, { breakBuild = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'upd-tree-'));
  const top = path.join(dir, 'o-r-abc'); mkdirSync(path.join(top, 'core/backend/src'), { recursive: true }); mkdirSync(path.join(top, 'modules'), { recursive: true });
  writeFileSync(path.join(top, 'package.json'), JSON.stringify({ name: 'fake', version, private: true, scripts: { build: breakBuild ? 'node -e "process.exit(1)"' : `node -e "require('fs').mkdirSync('core/frontend/dist',{recursive:true});require('fs').writeFileSync('core/frontend/dist/index.html','v${version}')"` } }));
  writeFileSync(path.join(top, 'package-lock.json'), JSON.stringify({ name: 'fake', version, lockfileVersion: 3, requires: true, packages: { '': { name: 'fake', version } } }));
  writeFileSync(path.join(top, 'core/backend/src/server.js'), `// ${version}`);
  const tgz = path.join(dir, 'r.tgz');
  execFileSync('tar', ['-czf', tgz, '-C', dir, 'o-r-abc']);
  return readFileSync(tgz);
}

async function harness(t, { breakBuild = false, healthy = true, current = '0.2.0', published = ['release.tar.gz', 'SHA256SUMS'], offline = false } = {}) {
  const base = mkdtempSync(path.join(tmpdir(), 'upd-env-'));
  const rootDir = path.join(base, 'app');
  mkdirSync(path.join(rootDir, 'core/backend/src'), { recursive: true }); mkdirSync(path.join(rootDir, 'modules/local-mod'), { recursive: true });
  writeFileSync(path.join(rootDir, 'package.json'), JSON.stringify({ name: 'fake', version: current }));
  writeFileSync(path.join(rootDir, 'core/backend/src/server.js'), `// ${current}`);
  writeFileSync(path.join(rootDir, '.env'), 'SECRET=1\n');
  writeFileSync(path.join(rootDir, 'modules/local-mod/module.json'), '{}');
  const gh = await fakeGithub({ tarball: makeTree('0.2.1', { breakBuild }), releases: (b) => [{ tag_name: 'v0.2.1', name: 'v0.2.1', published_at: '2026-01-01T00:00:00Z', body: '## Fixes\n- a', html_url: 'https://github.com/o/r/releases/v0.2.1', tarball_url: `${b}/tarball/v0.2.1`, assets: published.map((name) => ({ name, url: `${b}/assets/${name}`, browser_download_url: `${b}/assets/${name}` })) }, { tag_name: 'v1.0.0', prerelease: true }] });
  const health = http.createServer((_q, res) => { res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ status: healthy ? 'ok' : 'degraded' })); });
  await new Promise((r) => health.listen(0, '127.0.0.1', r));
  const crypto = createCrypto({ masterKey: 'e'.repeat(64) });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), DEPLOYMENT_MODE: 'standalone' });
  const settings = createSettingsService({ repo: memoryRepos().settings, crypto, config });
  await settings.load();
  await settings.patch({ updater: { githubRepo: 'o/r', backupBeforeUpdate: true } });
  const events = []; const progress = [];
  const bus = { emit: (e) => events.push(e) };
  let exited = 0;
  const history = createHistory(); const state = createState();
  const mk = () => createUpdater({
    settings, bus, config: { ...config, updaterRootDir: `${rootDir}/`, /* comme DEFAULT_ROOT en production */ updaterHealthUrl: `http://127.0.0.1:${health.address().port}/api/health`, updaterStartDelayMs: 200, updaterHealthTimeoutS: 3, updaterOfflineSwap: offline },
    log: { warn() {}, error() {}, info() {} }, emitProgress: (p) => progress.push(p), githubBase: gh.base, allowAnyHost: true, exit: () => { exited++; }, timers: false, history, state,
  });
  const updater = mk();
  const cleanup = () => { for (const s of [gh, health]) { s.closeAllConnections(); s.close(); } updater.stop(); };
  t.after(cleanup);
  return { rootDir, updater, mk, events, progress, settings, cleanup, exited: () => exited, version: () => JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version };
}

test('pipeline : check → apply → bascule atomique → watchdog sain → completed au redémarrage', async (t) => {
  const h = await harness(t);
  await h.updater.init();
  const st = await h.updater.check();
  assert.equal(st.currentVersion, '0.2.0'); assert.equal(st.latest.tagName, 'v0.2.1'); assert.equal(st.latest.kind, 'patch'); // la pré-release 1.0.0 est ignorée
  assert.ok(h.events.some((e) => e.type === 'system.update.available'));
  const { historyId } = await h.updater.apply({ targetTag: 'v0.2.1', actor: 'a@x.io' });
  await waitFor(() => h.exited() > 0);
  assert.equal(h.version(), '0.2.1');
  assert.equal(readFileSync(path.join(h.rootDir, 'core/frontend/dist/index.html'), 'utf8'), 'v0.2.1');
  assert.equal(readFileSync(path.join(h.rootDir, '.env'), 'utf8'), 'SECRET=1\n'); // configuration locale reportée
  assert.ok(existsSync(path.join(h.rootDir, 'modules/local-mod/module.json'))); // module local conservé
  assert.ok(existsSync(`${h.rootDir}.previous/package.json`)); // version précédente conservée pour le repli
  assert.ok(existsSync(path.join(h.rootDir, 'backups/updates'))); // sauvegarde créée avant la bascule
  assert.deepEqual(h.progress.map((p) => p.step).filter((s, i, a) => a.indexOf(s) === i), ['checking', 'backing_up', 'downloading', 'building', 'switching', 'restarting']);
  // « Nouveau processus » : un second moteur lit le résultat du chien de garde au démarrage.
  await waitFor(() => existsSync(`${h.rootDir}.updater/result.json`));
  const next = h.mk(); await next.init();
  const rows = await next.history();
  assert.equal(rows[0].id, historyId); assert.equal(rows[0].status, 'completed'); assert.equal(rows[0].from, '0.2.0'); assert.equal(rows[0].to, '0.2.1');
  assert.ok(!JSON.stringify(rows).includes('SECRET'));
  next.stop();
});

test('build en échec : staging supprimé, instance intacte, historique « failed »', async (t) => {
  const h = await harness(t, { breakBuild: true });
  await h.updater.init(); await h.updater.check();
  const { historyId } = await h.updater.apply({ targetTag: 'v0.2.1' });
  await waitFor(async () => (await h.updater.history())[0]?.status === 'failed');
  assert.equal(h.version(), '0.2.0'); assert.equal(h.exited(), 0);
  assert.ok(!existsSync(`${h.rootDir}.staging`)); assert.ok(!existsSync(`${h.rootDir}.previous`));
  assert.ok(h.events.some((e) => e.type === 'system.update.failed'));
  assert.equal(h.updater.status().running, null);
  void historyId;
});

for (const [label, published] of [['aucun asset (tarball GitHub)', []], ['archive sans SHA256SUMS', ['release.tar.gz']], ['SHA256SUMS sans archive', ['SHA256SUMS']]]) {
  test(`checksum obligatoire : ${label} → mise à jour refusée, instance intacte`, async (t) => {
    const h = await harness(t, { published });
    await h.updater.init(); await h.updater.check();
    await h.updater.apply({ targetTag: 'v0.2.1' });
    const row = await waitFor(async () => { const r = (await h.updater.history())[0]; return r?.status === 'failed' || h.exited() ? r : null; });
    assert.equal(h.exited(), 0);
    assert.equal(h.version(), '0.2.0');
    assert.match(JSON.stringify(row), /CHECKSUM_MISSING/);
    assert.ok(!existsSync(`${h.rootDir}.staging`));
  });
}

test('healthcheck KO : rollback automatique vers la version précédente', async (t) => {
  const h = await harness(t, { healthy: false });
  await h.updater.init(); await h.updater.check();
  const { historyId } = await h.updater.apply({ targetTag: 'v0.2.1' });
  await waitFor(() => h.exited() > 0);
  assert.equal(h.version(), '0.2.1');
  await waitFor(() => existsSync(`${h.rootDir}.updater/result.json`), 30_000);
  assert.equal(h.version(), '0.2.0'); // arbre précédent restauré
  assert.ok(existsSync(`${h.rootDir}.failed`));
  const next = h.mk(); await next.init();
  const row = (await next.history())[0];
  assert.equal(row.id, historyId); assert.equal(row.status, 'rolled_back');
  assert.ok(h.events.some((e) => e.type === 'system.update.rolled_back'));
  next.stop();
});

test('verrou anti-concurrence : deuxième apply refusé (409), tag invalide ou inconnu refusés', async (t) => {
  const h = await harness(t);
  await h.updater.init(); await h.updater.check();
  await assert.rejects(h.updater.apply({ targetTag: 'v9.9.9' }), (e) => e.code === 'NOT_FOUND');
  await assert.rejects(h.updater.apply({ targetTag: 'v0.2.1; rm -rf /' }), (e) => e.code === 'TAG_INVALID');
  await h.updater.apply({ targetTag: 'v0.2.1' });
  await assert.rejects(h.updater.apply({ targetTag: 'v0.2.1' }), (e) => e.code === 'UPDATE_IN_PROGRESS' && e.statusCode === 409);
  await waitFor(() => h.exited() > 0);

});

test('mode auto-patch : applique un correctif dans la fenêtre, jamais un majeur', async (t) => {
  const h = await harness(t);
  await h.settings.patch({ updater: { updateMode: 'auto-patch', maintenanceWindow: { enabled: false } } });
  await h.updater.init();
  await h.updater.check();
  await waitFor(() => h.exited() > 0); // check → maybeAuto → apply
  assert.equal(h.version(), '0.2.1');


  const m = await harness(t, { current: '0.1.0' }); // 0.1.0 → 0.2.1 = minor : auto-patch ne l'applique pas
  await m.settings.patch({ updater: { updateMode: 'auto-patch', maintenanceWindow: { enabled: false } } });
  await m.updater.init(); await m.updater.check(); await sleep(500);
  assert.equal(m.exited(), 0); assert.equal(m.updater.status().autoEligible, false);

});

test('carryOver : data/ (clés générées, runtime.json, jeton) et .env sont reportés dans le staging', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'upd-root-')); const staging = mkdtempSync(path.join(tmpdir(), 'upd-stg-'));
  mkdirSync(path.join(root, 'data', 'secrets'), { recursive: true }); mkdirSync(path.join(root, 'modules'), { recursive: true }); mkdirSync(path.join(staging, 'modules'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'secrets', 'keys.json'), '{"masterKey":"k"}'); writeFileSync(path.join(root, '.env'), 'PORT=3001\n');
  await carryOver({ rootDir: root, staging });
  assert.equal(readFileSync(path.join(staging, 'data', 'secrets', 'keys.json'), 'utf8'), '{"masterKey":"k"}');
  assert.equal(readFileSync(path.join(staging, '.env'), 'utf8'), 'PORT=3001\n');
});

test('vérification : une base indisponible ne fait pas échouer check() (appelé depuis un timer : sinon le serveur plante)', async () => {
  const gh = await fakeGithub({ releases: () => [] });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), DEPLOYMENT_MODE: 'standalone' });
  const settings = createSettingsService({ repo: memoryRepos().settings, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), config });
  await settings.load();
  await settings.patch({ updater: { githubRepo: 'o/r' } });
  const state = { ...createState(), set: async () => { throw new Error('connexion MongoDB perdue'); } };
  const updater = createUpdater({ settings, config, log: { warn() {}, error() {}, info() {} }, emitProgress() {}, githubBase: gh.base, allowAnyHost: true, timers: false, history: createHistory(), state });
  try { assert.equal((await updater.check()).updateAvailable, false); } finally { updater.stop(); gh.closeAllConnections(); gh.close(); }
});

test('downloadFile : hôtes de redirection GitHub autorisés, tout autre hôte refusé', async () => {
  const dest = path.join(mkdtempSync(path.join(tmpdir(), 'ologicos-dl-')), 'f');
  const via = (finalUrl) => async () => Object.defineProperty(new Response('ok'), 'url', { value: finalUrl });
  const url = 'https://github.com/o/r/releases/download/v1.0.0/a.tar.gz';
  for (const h of ['release-assets.githubusercontent.com', 'objects.githubusercontent.com']) {
    assert.equal((await downloadFile({ url, dest, fetchImpl: via(`https://${h}/x`) })).size, 2);
  }
  for (const u of ['https://raw.githubusercontent.com/x', 'https://release-assets.githubusercontent.com.evil.test/x', 'http://release-assets.githubusercontent.com/x']) {
    await assert.rejects(downloadFile({ url, dest, fetchImpl: via(u) }), { code: 'URL_FORBIDDEN' });
  }
});

// Windows : le dossier en service ne peut pas être renommé par le serveur lui-même ; le chien de garde bascule serveur arrêté.
test('bascule hors ligne (Windows) : le chien de garde échange les dossiers, lève le « hold » et le résultat est « completed »', async (t) => {
  const h = await harness(t, { offline: true });
  await h.updater.init(); await h.updater.check();
  await h.updater.apply({ targetTag: 'v0.2.1' });
  await waitFor(() => h.exited() > 0);
  await waitFor(() => existsSync(`${h.rootDir}.updater/result.json`), 30_000);
  assert.equal(h.version(), '0.2.1');
  assert.equal(JSON.parse(readFileSync(`${h.rootDir}.updater/result.json`, 'utf8')).status, 'ok');
  assert.ok(!existsSync(`${h.rootDir}.updater/hold`));
  assert.ok(!existsSync(`${h.rootDir}.staging`)); // basculé par le chien de garde, pas par le serveur
  assert.ok(existsSync(`${h.rootDir}.previous/package.json`));
  assert.equal(readFileSync(path.join(h.rootDir, '.env'), 'utf8'), 'SECRET=1\n');
});

test('bascule hors ligne + healthcheck KO : retour arrière, « hold » levé', async (t) => {
  const h = await harness(t, { offline: true, healthy: false });
  await h.updater.init(); await h.updater.check();
  await h.updater.apply({ targetTag: 'v0.2.1' });
  await waitFor(() => h.exited() > 0);
  await waitFor(() => existsSync(`${h.rootDir}.updater/result.json`), 30_000);
  assert.equal(JSON.parse(readFileSync(`${h.rootDir}.updater/result.json`, 'utf8')).status, 'rolled_back');
  assert.equal(h.version(), '0.2.0');
  assert.ok(!existsSync(`${h.rootDir}.updater/hold`));
});

test('lanceur Windows : run.cmd absent ou sans marqueur « hold » → WINDOWS_RUNNER_OUTDATED', async () => {
  const { checkWindowsRunner } = await import('./strategies/standalone.js');
  const base = mkdtempSync(path.join(tmpdir(), 'upd-run-')); const root = path.join(base, 'app'); mkdirSync(root);
  await assert.rejects(checkWindowsRunner({ rootDir: root }), (e) => e.code === 'WINDOWS_RUNNER_OUTDATED');
  writeFileSync(path.join(base, 'run.cmd'), '@echo off\r\n:loop\r\ngoto loop\r\n');
  await assert.rejects(checkWindowsRunner({ rootDir: root }), (e) => e.code === 'WINDOWS_RUNNER_OUTDATED');
  writeFileSync(path.join(base, 'run.cmd'), '@echo off\r\nrem ologicos-hold\r\n');
  await checkWindowsRunner({ rootDir: root });
});

test('baseEnv : aucun secret applicatif transmis à npm / au chien de garde', async () => {
  const { baseEnv } = await import('./strategies/platform.js');
  process.env.JWT_SECRET = 'secret-test';
  const env = baseEnv({ CI: '1' });
  delete process.env.JWT_SECRET;
  assert.equal(env.CI, '1'); assert.ok(!('JWT_SECRET' in env));
  assert.ok(Object.values(env).every((v) => v !== undefined));
});

test('carryOver : un module optionnel resté dans modules/ rejoint le dossier de son édition', async () => {
  const base = mkdtempSync(path.join(tmpdir(), 'carry-'));
  const root = path.join(base, 'app'); const staging = path.join(base, 'app.staging');
  for (const d of ['modules/adguard-home', 'modules/plex', 'modules-homelab/plex']) mkdirSync(path.join(root, d), { recursive: true });
  for (const f of ['modules/adguard-home', 'modules/plex', 'modules-homelab/plex']) writeFileSync(path.join(root, f, 'module.json'), JSON.stringify({ from: f }));
  mkdirSync(staging, { recursive: true });
  await carryOver({ rootDir: root, staging });
  assert.ok(existsSync(path.join(staging, 'modules-homelab/adguard-home/module.json')));
  assert.ok(!existsSync(path.join(staging, 'modules/adguard-home')) && !existsSync(path.join(staging, 'modules/plex')));
  assert.equal(JSON.parse(readFileSync(path.join(staging, 'modules-homelab/plex/module.json'), 'utf8')).from, 'modules-homelab/plex');
});
