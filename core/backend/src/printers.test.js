// Tests du module printers : codec IPP, décodage RFC 3805, collecteurs (connecteurs simulés), service d'impression.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRequest, decodeResponse, OP, TAG, str, int, attrsOf, isSuccess } from '../../../modules-homelab/printers/backend/ipp/codec.js';
import { decodeErrorState, supplyLevel, supplyKind, supplyColor, reasonsToErrors, deriveState } from '../../../modules-homelab/printers/backend/decode.js';
import { buildSnapshot, collectSnmp, O } from '../../../modules-homelab/printers/backend/collectors/snmpPrinter.js';
import { buildIppSnapshot, collectIpp } from '../../../modules-homelab/printers/backend/collectors/ippPrinter.js';
import { normalizeConfig, snmpTarget, ippUrl, PrinterError } from '../../../modules-homelab/printers/backend/common.js';

test('IPP : requête Get-Printer-Attributes (octets exacts de l\'en-tête et des attributs)', () => {
  const b = encodeRequest({ operationId: OP.GET_PRINTER_ATTRIBUTES, requestId: 7, groups: [{ tag: TAG.OPERATION, attrs: [['attributes-charset', str(TAG.CHARSET, 'utf-8')], ['requested-attributes', [str(TAG.KEYWORD, 'a'), str(TAG.KEYWORD, 'b')]]] }] });
  assert.deepEqual([...b.subarray(0, 8)], [1, 1, 0, 0x0b, 0, 0, 0, 7]);
  assert.equal(b[8], TAG.OPERATION);
  assert.equal(b[9], TAG.CHARSET);
  assert.equal(b.readUInt16BE(10), 18); // « attributes-charset »
  assert.equal(b[b.length - 1], TAG.END);
  // valeur additionnelle : nom vide
  const tail = b.subarray(b.length - 1 - 6, b.length - 1); // tag + longueur de nom (0) + longueur de valeur + « b »
  assert.equal(tail[0], TAG.KEYWORD); assert.equal(tail.readUInt16BE(1), 0);
});

test('IPP : Print-Job embarque le document après end-of-attributes', () => {
  const pdf = Buffer.from('%PDF-1.4 test');
  const b = encodeRequest({ operationId: OP.PRINT_JOB, groups: [{ tag: TAG.OPERATION, attrs: [['job-name', str(TAG.NAME, 'x')]] }, { tag: TAG.JOB, attrs: [['copies', int(3)]] }], data: pdf });
  assert.ok(b.subarray(b.length - pdf.length).equals(pdf));
  assert.equal(b[b.length - pdf.length - 1], TAG.END);
});

const attr = (tag, name, val) => { const n = Buffer.from(name); const h = Buffer.alloc(3); h[0] = tag; h.writeUInt16BE(n.length, 1); const l = Buffer.alloc(2); l.writeUInt16BE(val.length); return Buffer.concat([h, n, l, val]); };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };

test('IPP : décodage d\'une réponse (multi-valeurs, collection ignorée sans désynchronisation)', () => {
  const head = Buffer.from([1, 1, 0, 0, 0, 0, 0, 1]);
  const coll = Buffer.concat([attr(TAG.BEG_COLLECTION, 'media-col', Buffer.alloc(0)), attr(TAG.MEMBER_NAME, '', Buffer.from('media-size')), attr(TAG.INTEGER, '', i32(21000)), attr(TAG.END_COLLECTION, '', Buffer.alloc(0))]);
  const body = Buffer.concat([head, Buffer.from([TAG.PRINTER]),
    attr(TAG.TEXT, 'printer-make-and-model', Buffer.from('HP LaserJet')),
    attr(TAG.INTEGER, 'marker-levels', i32(80)), attr(TAG.INTEGER, '', i32(-3)),
    coll, attr(TAG.ENUM, 'printer-state', i32(3)), Buffer.from([TAG.END])]);
  const r = decodeResponse(body);
  assert.equal(isSuccess(r.status), true);
  const a = attrsOf(r, TAG.PRINTER);
  assert.equal(a['printer-make-and-model'], 'HP LaserJet');
  assert.deepEqual(a['marker-levels'], [80, -3]);
  assert.deepEqual(a['media-col'], { 'media-size': 21000 });
  assert.equal(a['printer-state'], 3);
});

test('IPP : trame tronquée ou hostile → ipp_malformed, jamais d\'accès hors borne', () => {
  assert.throws(() => decodeResponse(Buffer.from([1, 1])), /ipp_malformed/);
  const bad = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 1, TAG.PRINTER, TAG.TEXT, 0xff, 0xff])]);
  assert.throws(() => decodeResponse(bad), /ipp_malformed/);
  assert.throws(() => decodeResponse(Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 1]), attr(TAG.TEXT, 'x', Buffer.from('y'))])), /ipp_malformed/); // attribut hors groupe
});

test('RFC 2790 : bitmask hrPrinterDetectedErrorState', () => {
  assert.deepEqual(decodeErrorState('0x8000'), ['lowPaper']);
  assert.deepEqual(decodeErrorState('0x4000'), ['noPaper']);
  assert.deepEqual(decodeErrorState('0x2000'), ['lowToner']);
  assert.deepEqual(decodeErrorState('0x1000'), ['noToner']);
  assert.deepEqual(decodeErrorState('0x0800'), ['doorOpen']);
  assert.deepEqual(decodeErrorState('0x0400'), ['jammed']);
  assert.deepEqual(decodeErrorState('0x0200'), ['offline']);
  assert.deepEqual(decodeErrorState('0x0100'), ['serviceRequested']);
  assert.deepEqual(decodeErrorState('0x0480'), ['jammed', 'inputTrayMissing']);
  assert.deepEqual(decodeErrorState('0x0000'), []);
  assert.deepEqual(decodeErrorState(undefined), []);
  assert.deepEqual(decodeErrorState('@'), ['noPaper']); // 1 octet imprimable 0x40
  assert.deepEqual(decodeErrorState('0x0002'), ['overduePreventMaint']);
});

test('RFC 3805 : valeurs spéciales de niveau (-1, -2, -3), pourcentage, couleurs, familles', () => {
  assert.deepEqual(supplyLevel(-3, 100), { pct: null, state: 'ok' });
  assert.deepEqual(supplyLevel(-2, 100), { pct: null, state: 'unknown' });
  assert.deepEqual(supplyLevel(-1, 100), { pct: null, state: 'unknown' });
  assert.deepEqual(supplyLevel(50, 200), { pct: 25, state: 'known' });
  assert.deepEqual(supplyLevel(0, 100), { pct: 0, state: 'known' });
  assert.deepEqual(supplyLevel(500, 100), { pct: 100, state: 'known' });
  assert.equal(supplyLevel(10, -2).state, 'unknown');
  assert.equal(supplyColor('cyan', ''), 'cyan'); assert.equal(supplyColor('', 'Magenta Toner'), 'magenta');
  assert.equal(supplyColor(null, 'Cartouche Jaune'), 'yellow'); assert.equal(supplyColor('', 'Black Cartridge'), 'black'); assert.equal(supplyColor('', 'Fuser Kit'), 'other');
  assert.equal(supplyKind(3), 'toner'); assert.equal(supplyKind(9), 'drum'); assert.equal(supplyKind(4), 'waste'); assert.equal(supplyKind(15), 'fuser'); assert.equal(supplyKind(1, 'Imaging drum'), 'drum');
  assert.deepEqual(reasonsToErrors(['toner-low-warning', 'media-jam-error', 'cover-open', 'none']).sort(), ['doorOpen', 'jammed', 'lowToner']);
});

const vb = (oid, value) => ({ oid, type: 'OctetString', value });
test('Snapshot SNMP : consommables, colorants, bacs, compteur', () => {
  const S = O.supplies; const C = O.colorant; const I = O.inputs;
  const rows = [];
  [['1', 3, 'Black Toner', 100, 40, '1'], ['2', 3, 'Cyan Toner', 100, -3, '2'], ['3', 9, 'Drum Unit', 100, 0, '0'], ['4', 4, 'Waste Toner Box', 100, -2, '0']].forEach(([i, type, d, max, lvl, col]) => {
    rows.push(vb(`${S}.3.1.${i}`, Number(col)), vb(`${S}.5.1.${i}`, type), vb(`${S}.6.1.${i}`, d), vb(`${S}.8.1.${i}`, max), vb(`${S}.9.1.${i}`, lvl));
  });
  const snap = buildSnapshot({
    sys: 'HP LaserJet Pro', status: 4, errorState: '0x2000', deviceDescr: 'HP LaserJet Pro M404', serial: 'SN123', life: 12345, lcd: ['Ready', ''],
    supplyRows: rows, colorantRows: [vb(`${C}.4.1.1`, 'black'), vb(`${C}.4.1.2`, 'cyan')],
    inputRows: [vb(`${I}.13.1.1`, 'Tray 1'), vb(`${I}.9.1.1`, 250), vb(`${I}.10.1.1`, 0), vb(`${I}.12.1.1`, 'A4'), vb(`${I}.13.1.2`, 'Tray 2'), vb(`${I}.9.1.2`, 500), vb(`${I}.10.1.2`, 250)],
  });
  assert.equal(snap.model, 'HP LaserJet Pro M404'); assert.equal(snap.serial, 'SN123'); assert.equal(snap.pageCount, 12345);
  assert.equal(snap.printerState, 'printing'); assert.deepEqual(snap.errors, ['lowToner']); assert.deepEqual(snap.lcd, ['Ready']);
  const by = Object.fromEntries(snap.supplies.map((s) => [s.index, s]));
  assert.deepEqual([by['1.1'].color, by['1.1'].pct, by['1.1'].kind], ['black', 40, 'toner']);
  assert.deepEqual([by['1.2'].color, by['1.2'].pct, by['1.2'].state], ['cyan', null, 'ok']);
  assert.deepEqual([by['1.3'].kind, by['1.3'].pct], ['drum', 0]);
  assert.equal(by['1.4'].state, 'unknown');
  assert.equal(snap.trays.length, 2); assert.equal(snap.trays[0].empty, true); assert.equal(snap.trays[1].pct, 50);
});

const cfg = (o = {}) => normalizeConfig({ host: '10.0.0.5', ...o });

test('collectSnmp : imprimante muette → NO_SNMP ; secrets absents des erreurs', async () => {
  const ctx = { connectors: { snmp: { get: async () => { throw Object.assign(new Error('boom community=secret'), { code: 'TIMEOUT' }); }, walk: async () => [] } } };
  await assert.rejects(collectSnmp(ctx, cfg({ snmpCommunity: 'secret' })), (e) => e instanceof PrinterError && e.code === 'NO_SNMP' && !JSON.stringify(e).includes('secret') && !e.message.includes('secret'));
  const none = { connectors: { snmp: { get: async () => [{ oid: O.sysDescr, error: 'noSuchObject' }, {}, {}], walk: async () => [] } } };
  await assert.rejects(collectSnmp(none, cfg()), (e) => e.code === 'NO_SNMP');
});

test('Config : validation stricte (hôte, chemin IPP, ports) et cible SNMPv3', () => {
  for (const bad of [{ host: '' }, { host: 'a b' }, { host: '10.0.0.1/../x' }, { host: '10.0.0.1', ippPath: 'ipp/print' }, { host: '10.0.0.1', ippPath: '/a?b=1' }, { host: '10.0.0.1', ippPort: 70000 }, { host: '10.0.0.1', protocol: 'x' }, { host: '10.0.0.1', snmpVersion: '4' }]) {
    assert.throws(() => normalizeConfig(bad), (e) => e.code === 'invalid_config', JSON.stringify(bad));
  }
  const c = cfg({ ippUseTls: true, ippPort: 443, ippPath: '/ipp/print' });
  assert.equal(ippUrl(c), 'https://10.0.0.5:443/ipp/print');
  const t3 = snmpTarget(cfg({ snmpVersion: '3', username: 'u', authKey: 'a', privKey: 'p' }));
  assert.equal(t3.v3.level, 'authPriv'); assert.equal(t3.community, undefined);
  assert.equal(snmpTarget(cfg({ snmpVersion: '3', username: 'u' })).v3.level, 'noAuthNoPriv');
  assert.equal(snmpTarget(cfg()).community, 'public');
});

test('Snapshot IPP : marker-* normalisés, capacités, raisons', () => {
  const s = buildIppSnapshot({
    'printer-make-and-model': 'Brother HL-L2350DW', 'printer-uuid': 'urn:uuid:abcd', 'printer-state': 3, 'printer-state-reasons': ['toner-low-warning', 'none'],
    'marker-names': ['Black Toner', 'Drum'], 'marker-levels': [12, -3], 'marker-colors': ['#000000', '#000000'], 'marker-types': ['toner', 'opc'], 'marker-low-levels': [15, 10],
    'printer-impressions-completed': 4321, 'document-format-supported': ['application/pdf', 'image/jpeg'], 'sides-supported': ['one-sided', 'two-sided-long-edge'], 'color-supported': false,
  });
  assert.equal(s.model, 'Brother HL-L2350DW'); assert.equal(s.uuid, 'abcd'); assert.equal(s.printerState, 'idle'); assert.deepEqual(s.errors, ['lowToner']);
  assert.deepEqual([s.supplies[0].pct, s.supplies[0].color, s.supplies[0].kind], [12, 'black', 'toner']);
  assert.deepEqual([s.supplies[1].kind, s.supplies[1].state], ['drum', 'ok']);
  assert.equal(s.pageCount, 4321); assert.equal(s.capabilities.pdf, true); assert.equal(s.capabilities.duplex, true);
  assert.equal(deriveState({ status: 'ok', printerState: 'idle', errors: s.errors, supplies: s.supplies }), 'toner');
  assert.equal(deriveState({ status: 'down' }), 'offline');
  assert.equal(deriveState({ status: 'ok', errors: ['jammed'] }), 'error');
  assert.equal(deriveState({ status: 'ok', printerState: 'printing' }), 'printing');
});

test('collectIpp : POST application/ipp via ctx.connectors.rest, TLS configurable, erreurs génériques', async () => {
  const calls = [];
  const resp = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 1, TAG.PRINTER]), attr(TAG.TEXT, 'printer-make-and-model', Buffer.from('X Y')), attr(TAG.ENUM, 'printer-state', i32(4)), Buffer.from([TAG.END])]);
  const ctx = { connectors: { rest: { request: async (o) => { calls.push(o); return { status: 200, body: resp }; } } } };
  const s = await collectIpp(ctx, cfg({ ippUseTls: true, ippPort: 443 }));
  assert.equal(s.model, 'X Y'); assert.equal(s.printerState, 'printing');
  assert.equal(calls[0].url, 'https://10.0.0.5:443/ipp/print'); assert.equal(calls[0].headers['content-type'], 'application/ipp'); assert.equal(calls[0].insecure, true);
  const down = { connectors: { rest: { request: async () => { throw Object.assign(new Error('x'), { code: 'CONNECT' }); } } } };
  await assert.rejects(collectIpp(down, cfg()), (e) => e.code === 'UNREACHABLE');
});

// ── collect + printService (connecteurs et contexte simulés) ────────────────────────────────────────
import { activeAlerts, collect } from '../../../modules-homelab/printers/backend/collect.js';
import { createPrintService, normalizeJob } from '../../../modules-homelab/printers/backend/printService.js';
import { buildTestPage } from '../../../modules-homelab/printers/backend/testpage.js';
import { forget } from '../../../modules-homelab/printers/backend/state.js';

const mkCtx = ({ rest, snmp, net, inst } = {}) => {
  const events = []; const jobs = []; let n = 0;
  const instance = { id: 'p1', name: 'Compta', enabled: true, config: { host: '10.0.0.5', protocol: 'auto', ...(inst ?? {}) } };
  const coll = (name) => ({
    insertOne: async (d) => { const _id = `j${++n}`; jobs.push({ _id, ...d }); return { insertedId: _id }; },
    updateOne: async () => ({}), deleteMany: async () => ({}), findOne: async () => null,
    find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => jobs }) }), limit: () => ({ toArray: async () => jobs.filter((j) => j.status === 'submitted') }), toArray: async () => [] }),
  });
  const ctx = {
    connectors: { snmp: snmp ?? { get: async () => { throw Object.assign(new Error('x'), { code: 'TIMEOUT' }); }, walk: async () => [] }, rest: rest ?? { request: async () => { throw Object.assign(new Error('x'), { code: 'CONNECT' }); } }, net: net ?? {} },
    db: { forInstance: () => ({ collection: coll }) }, events: { emit: (type, payload, o) => events.push({ type, payload, ...o }) },
    getInstance: async (id) => { if (id !== 'p1') throw Object.assign(new Error('nf'), { statusCode: 404 }); return instance; },
    getInstanceAlertThreshold: async () => null, logger: { warn() {}, info() {} },
  };
  return { ctx, instance, events, jobs };
};
const ippOk = (jobId = 42, extra = Buffer.alloc(0)) => Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 2, TAG.JOB]), attr(TAG.INTEGER, 'job-id', i32(jobId)), extra, Buffer.from([TAG.END])]);
const ippStatus = (code) => Buffer.from([1, 1, code >> 8, code & 255, 0, 0, 0, 2, TAG.END]);
const printerAttrs = (state = 3, reasons = []) => Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 1, TAG.PRINTER]), attr(TAG.TEXT, 'printer-make-and-model', Buffer.from('Test MFP')), attr(TAG.ENUM, 'printer-state', i32(state)),
  ...reasons.map((r, i) => attr(TAG.KEYWORD, i ? '' : 'printer-state-reasons', Buffer.from(r))), Buffer.from([TAG.END])]);
const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');

test('activeAlerts : seuils, toner vide, bourrage, bac vide, matériel, hors ligne', () => {
  const sup = [{ kind: 'toner', color: 'black', pct: 10 }, { kind: 'toner', color: 'cyan', pct: 0 }, { kind: 'toner', color: 'magenta', pct: 60 }, { kind: 'drum', color: 'other', pct: 0 }, { kind: 'waste', receptacle: true, pct: 0, color: 'other' }];
  const a = activeAlerts({ status: 'degraded', errors: ['jammed', 'doorOpen'], supplies: sup, trays: [{ empty: true }, { level: 0 }] }, 15);
  assert.deepEqual([...a.keys()].sort(), ['hardware', 'paper_empty', 'paper_jam', 'toner_empty:cyan', 'toner_low:black']);
  assert.equal(a.get('paper_jam').severity, 'critical'); assert.equal(a.get('toner_empty:cyan').severity, 'critical');
  assert.equal(activeAlerts({ status: 'ok', errors: [], supplies: [{ kind: 'toner', color: 'black', pct: 15 }] }, 14).size, 0); // seuil personnalisé
  assert.deepEqual([...activeAlerts({ status: 'ok', errors: ['lowToner'], supplies: [] }).keys()], ['toner_low:all']); // repli bitmask
  assert.deepEqual([...activeAlerts({ status: 'down' }).keys()], ['offline']);
});

test('collect auto : SNMP muet → repli IPP, protocole mémorisé, événements aux transitions seulement', async () => {
  forget('p1');
  let reasons = ['toner-low-warning'];
  const { ctx, instance, events } = mkCtx({ rest: { request: async () => ({ status: 200, body: printerAttrs(3, reasons) }) } });
  const r1 = await collect(instance, ctx, { force: true });
  assert.equal(r1.snapshot.protocol, 'ipp'); assert.equal(r1.snapshot.protocolLabel, 'IPP');
  assert.deepEqual(events.filter((e) => e.type !== 'printers.metrics').map((e) => e.type), ['printers.toner_low']);
  await collect(instance, ctx, { force: true });
  assert.equal(events.filter((e) => e.type === 'printers.toner_low').length, 1); // pas de ré-émission
  reasons = [];
  await collect(instance, ctx, { force: true });
  assert.ok(events.some((e) => e.type === 'printers.toner_recovered'));
  assert.ok(events.every((e) => !JSON.stringify(e).includes('public')));
  forget('p1');
});

test('collect : injoignable = résultat `down` (pas d\'exception) + événement offline puis online', async () => {
  forget('p1');
  const { ctx, instance, events } = mkCtx();
  const r = await collect(instance, ctx, { force: true });
  assert.equal(r.status, 'down'); assert.equal(r.snapshot.state, 'offline');
  for (const k of ['supplies', 'trays', 'lcd', 'errors']) assert.deepEqual(r.snapshot[k], [], k); // première collecte injoignable : l'UI lit `.length`
  assert.ok(events.some((e) => e.type === 'printers.offline' && e.severity === 'warning'));
  const bad = await collect({ ...instance, config: { host: '' } }, ctx, { force: true });
  assert.equal(bad.status, 'down'); forget('p1');
});

test('normalizeJob : taille, signature %PDF-, copies 1–10, couleur, papier', () => {
  const cfg = normalizeConfig({ host: '10.0.0.5' });
  assert.equal(normalizeJob({ pdfBuffer: pdf }, cfg).copies, 1);
  assert.equal(normalizeJob({ pdfBuffer: pdf }, cfg).duplex, true);
  for (const bad of [{ pdfBuffer: Buffer.from('<html>................') }, { pdfBuffer: 'x' }, { pdfBuffer: pdf, copies: 11 }, { pdfBuffer: pdf, copies: 0 }, { pdfBuffer: pdf, colorMode: 'x' }, { pdfBuffer: pdf, mediaSize: 'a3' }, { pdfBuffer: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(8 * 1024 * 1024)]) }]) {
    assert.throws(() => normalizeJob(bad, cfg), (e) => e.code === 'invalid_input');
  }
});

test('printDocument : IPP Print-Job (attributs, job-id), journal et événement', async () => {
  forget('p1'); const sent = [];
  const rest = { request: async (o) => { sent.push(o); const op = o.body.readUInt16BE(2); return { status: 200, body: op === 0x0002 ? ippOk(77) : printerAttrs(3) }; } };
  const { ctx, jobs, events } = mkCtx({ rest });
  const r = await createPrintService(ctx).printDocument({ instanceId: 'p1', pdfBuffer: pdf, jobName: 'Rapport hebdo', copies: 2, duplex: true, colorMode: 'monochrome', source: 'report', actor: 'bob' });
  assert.deepEqual([r.ok, r.status, r.ippJobId, r.transport], [true, 'submitted', 77, 'ipp']);
  const req = sent.find((o) => o.body.readUInt16BE(2) === 0x0002).body.toString('latin1');
  for (const needle of ['application/pdf', 'two-sided-long-edge', 'print-color-mode', 'monochrome', 'copies', 'Rapport hebdo', 'na_letter_8.5x11in']) assert.ok(req.includes(needle), needle);
  assert.ok(req.endsWith('%PDF-1.4\n%%EOF\n'));
  assert.equal(jobs.length, 1); assert.deepEqual([jobs[0].status, jobs[0].source, jobs[0].actor, jobs[0].ippJobId], ['submitted', 'report', 'bob', 77]);
  assert.ok(events.some((e) => e.type === 'printers.job_submitted'));
  await assert.rejects(createPrintService(ctx).printDocument({ instanceId: 'autre', pdfBuffer: pdf }), (e) => e.statusCode === 404);
  forget('p1');
});

test('printDocument : bourrage / hors ligne / désactivée → pas d\'envoi, avertissement clair, journal failed', async () => {
  forget('p1');
  let calls = 0;
  const rest = { request: async (o) => { calls++; return { status: 200, body: o.body.readUInt16BE(2) === 0x0002 ? ippOk() : printerAttrs(3, ['media-jam-error']) }; } };
  const a = mkCtx({ rest });
  const r = await createPrintService(a.ctx).printDocument({ instanceId: 'p1', pdfBuffer: pdf });
  assert.deepEqual([r.ok, r.code, r.warning, r.errors], [false, 'PRINTER_BLOCKED', true, ['jammed']]);
  assert.equal(a.jobs[0].status, 'failed'); assert.ok(a.events.some((e) => e.type === 'printers.print_job_failed'));
  assert.equal(calls, 1); // seul le contrôle d'état est parti, jamais le Print-Job
  forget('p1');
  const off = mkCtx();
  assert.equal((await createPrintService(off.ctx).printDocument({ instanceId: 'p1', pdfBuffer: pdf })).code, 'OFFLINE');
  forget('p1');
  const dis = mkCtx({ inst: { printEnabled: false } });
  assert.equal((await createPrintService(dis.ctx).printDocument({ instanceId: 'p1', pdfBuffer: pdf })).code, 'PRINT_DISABLED');
  forget('p1');
});

test('printDocument : attributs refusés → second essai minimal ; repli JetDirect 9100 seulement si rawPdf', async () => {
  forget('p1'); let prints = 0;
  const rest = { request: async (o) => { const op = o.body.readUInt16BE(2); if (op !== 0x0002) return { status: 200, body: printerAttrs(3) }; prints++; return { status: 200, body: prints === 1 ? ippStatus(0x040b) : ippOk(5) }; } };
  const a = mkCtx({ rest });
  const r = await createPrintService(a.ctx).printDocument({ instanceId: 'p1', pdfBuffer: pdf });
  assert.equal(r.ok, true); assert.equal(prints, 2); forget('p1');

  const raw = []; const net = { resolve: async (h) => h, tcpSend: async (ip, port, data) => { raw.push({ ip, port, data }); return { ok: true }; } };
  const refuse = { request: async (o) => { if (o.body.readUInt16BE(2) !== 0x0002) return { status: 200, body: printerAttrs(3) }; throw Object.assign(new Error('x'), { code: 'CONNECT' }); } };
  const noRaw = mkCtx({ rest: refuse, net });
  assert.equal((await createPrintService(noRaw.ctx).printDocument({ instanceId: 'p1', pdfBuffer: pdf })).code, 'UNREACHABLE'); assert.equal(raw.length, 0); forget('p1');
  const withRaw = mkCtx({ rest: refuse, net, inst: { rawPdf: true, defaultMediaSize: 'iso_a4_210x297mm' } });
  const rr = await createPrintService(withRaw.ctx).printDocument({ instanceId: 'p1', pdfBuffer: pdf, copies: 3, duplex: false });
  assert.deepEqual([rr.ok, rr.transport, raw[0].port], [true, 'raw', 9100]);
  const text = raw[0].data.toString('latin1');
  for (const n of ['@PJL SET COPIES=3', '@PJL SET DUPLEX=OFF', '@PJL SET PAPER=A4', '@PJL ENTER LANGUAGE=PDF', '%PDF-1.4']) assert.ok(text.includes(n), n);
  forget('p1');
});

test('Page de test : PDF valide (xref cohérent), Letter/A4', () => {
  const a4 = buildTestPage({ name: 'Compta (1er)', host: '10.0.0.5' }); const lt = buildTestPage({ mediaSize: 'na_letter_8.5x11in' });
  assert.ok(a4.subarray(0, 5).toString() === '%PDF-' && a4.toString('latin1').trimEnd().endsWith('%%EOF'));
  assert.ok(a4.toString('latin1').includes('595 842') && lt.toString('latin1').includes('612 792'));
  const s = a4.toString('latin1'); const start = Number(/startxref\n(\d+)/.exec(s)[1]);
  assert.ok(s.slice(start).startsWith('xref'));
  const offs = [...s.matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
  offs.forEach((o, i) => assert.ok(s.slice(o).startsWith(`${i + 1} 0 obj`), `objet ${i + 1}`));
});

// ── Intégration : vrai connecteur REST ↔ faux serveur IPP (HTTP local), JetDirect réel via net.tcpSend ──────────
import http from 'node:http';
import net from 'node:net';
import { createRestConnector } from '../src/connectors/rest.js';
import { createNetConnector } from '../src/connectors/net.js';

test('intégration : Get-Printer-Attributes + Print-Job via le vrai connecteur REST ; document reçu intact', async () => {
  forget('p1');
  const received = [];
  const srv = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      received.push({ url: req.url, ctype: req.headers['content-type'], body });
      const op = body.readUInt16BE(2);
      res.setHeader('content-type', 'application/ipp');
      res.end(op === 0x0002 ? ippOk(1234) : printerAttrs(3, ['toner-low-warning']));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const rest = createRestConnector();
  const { ctx, instance, jobs } = mkCtx({ rest, inst: { host: '127.0.0.1', ippPort: port, protocol: 'ipp' } });
  const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(300_000, 0x41), Buffer.from('\n%%EOF\n')]);
  const r = await createPrintService(ctx).printDocument({ instanceId: 'p1', pdfBuffer: big, jobName: 'Intégration', copies: 1, duplex: false });
  assert.deepEqual([r.ok, r.ippJobId], [true, 1234]);
  const pj = received.find((x) => x.body.readUInt16BE(2) === 0x0002);
  assert.equal(pj.url, '/ipp/print'); assert.equal(pj.ctype, 'application/ipp');
  assert.ok(pj.body.subarray(pj.body.length - big.length).equals(big), 'PDF reçu octet pour octet');
  assert.equal(jobs[0].status, 'submitted');
  const snap = (await collect(instance, ctx, { force: true })).snapshot;
  assert.equal(snap.protocol, 'ipp'); assert.equal(snap.model, 'Test MFP'); assert.deepEqual(snap.errors, ['lowToner']);
  srv.close(); forget('p1');
});

test('intégration : JetDirect RAW réel (net.tcpSend) reçoit PJL + PDF', async () => {
  forget('p1');
  const got = []; const srv = net.createServer((s) => { const parts = []; s.on('data', (b) => parts.push(b)); s.on('end', () => { got.push(Buffer.concat(parts)); s.end(); }); s.on('error', () => {}); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const netc = createNetConnector({ allowLoopback: true });
  const refuse = { request: async (o) => { if (o.body.readUInt16BE(2) !== 0x0002) return { status: 200, body: printerAttrs(3) }; throw Object.assign(new Error('x'), { code: 'CONNECT' }); } };
  const m = mkCtx({ rest: refuse, net: { resolve: async () => '127.0.0.1', tcpSend: (ip, _p, d, o) => netc.tcpSend(ip, srv.address().port, d, o) }, inst: { rawPdf: true } });
  const r = await createPrintService(m.ctx).printDocument({ instanceId: 'p1', pdfBuffer: pdf, copies: 2 });
  assert.equal(r.transport, 'raw');
  await new Promise((r2) => setTimeout(r2, 50));
  assert.ok(got[0].toString('latin1').includes('@PJL SET COPIES=2') && got[0].includes(pdf));
  srv.close(); forget('p1');
});
