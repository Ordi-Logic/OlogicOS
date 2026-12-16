// Connecteur WinRM : exécute des pipelines de cmdlets PowerShell sur un hôte Windows via WS-Management + PSRP.
// target : { host, port=5986, useSsl=true, username, password, auth: 'ntlm'|'negotiate', insecure, certSha256?, configurationName? }
// `configurationName` sélectionne le point de terminaison (JEA compris) ; vide = Microsoft.PowerShell.
import tls from 'node:tls';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { ConnectorError, assertHost, assertPort } from '../errors.js';
import { createWsmanSession } from './wsman.js';
import * as P from './psrp.js';

const CLEANUP_TIMEOUT_MS = 5000;
const CONFIG_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const resourceUriOf = (configurationName) => `http://schemas.microsoft.com/powershell/${configurationName || 'Microsoft.PowerShell'}`;

function normalize(t) {
  if (!t || typeof t !== 'object') throw new ConnectorError('INVALID_TARGET', 'cible requise');
  assertHost(t.host);
  const useSsl = t.useSsl !== false;
  const port = assertPort(t.port, useSsl ? 5986 : 5985);
  if (typeof t.username !== 'string' || !t.username) throw new ConnectorError('INVALID_TARGET', 'username requis');
  if (typeof t.password !== 'string' || !t.password) throw new ConnectorError('INVALID_TARGET', 'password requis');
  const auth = t.auth ?? 'negotiate';
  if (!['ntlm', 'negotiate'].includes(auth)) throw new ConnectorError('AUTH_UNSUPPORTED', 'méthode d\'authentification WinRM non prise en charge');
  if (t.configurationName && !CONFIG_NAME.test(t.configurationName)) throw new ConnectorError('INVALID_TARGET', 'configurationName invalide');
  return { ...t, port, useSsl, auth };
}

export function createWinrmConnector({ sessionFactory = createWsmanSession, defaultTimeoutMs = 60_000 } = {}) {
  /**
   * Ouvre UNE session, y exécute les pipelines dans l'ordre, puis la ferme.
   * `pipelines` : tableau de [{ name, params }]. Retourne [{ output: string[], errors: string[] }]
   * (`errors` = identifiants d'erreur PowerShell ; un pipeline en échec n'interrompt pas les suivants).
   */
  async function run(target, pipelines, { timeoutMs = defaultTimeoutMs, signal, maxBytes } = {}) {
    const t = normalize(target);
    const payloads = pipelines.map((p) => P.createPipelineXml(p)); // valide tout avant d'ouvrir la connexion
    const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    const session = sessionFactory(t, { resourceUri: resourceUriOf(t.configurationName), signal: deadline, ...(maxBytes ? { maxBytes } : {}) });
    const rpid = P.newId();
    let objectId = 1;
    let shellId = null;
    const check = () => { if (deadline.aborted) throw new ConnectorError('TIMEOUT', 'WinRM : délai dépassé'); };
    try {
      const creation = Buffer.concat([
        ...P.fragment(P.encodeMessage(P.MSG.SESSION_CAPABILITY, rpid, P.EMPTY_GUID, P.sessionCapabilityXml()), objectId++),
        ...P.fragment(P.encodeMessage(P.MSG.INIT_RUNSPACEPOOL, rpid, P.EMPTY_GUID, P.initRunspacePoolXml()), objectId++),
      ]);
      shellId = await session.create(P.newId(), creation);
      const pool = P.createDefragmenter();
      for (let opened = false; !opened;) {
        check();
        for (const msg of pool.push(await session.receive(shellId))) {
          if (msg.type !== P.MSG.RUNSPACEPOOL_STATE) continue;
          const state = P.poolStateOf(msg.xml);
          if (state === P.POOL_STATE.OPENED) opened = true;
          else if (state === P.POOL_STATE.BROKEN || state === P.POOL_STATE.CLOSED) throw new ConnectorError('PROTOCOL', 'WinRM : la session PowerShell n\'a pas pu s\'ouvrir');
        }
      }
      const results = [];
      for (const xml of payloads) {
        check();
        const pid = P.newId();
        const commandId = await session.command(shellId, pid, P.fragment(P.encodeMessage(P.MSG.CREATE_PIPELINE, rpid, pid, xml), objectId++));
        const stream = P.createDefragmenter(maxBytes ? { maxBytes } : {});
        const res = { output: [], errors: [] };
        for (let done = false; !done;) {
          check();
          for (const msg of stream.push(await session.receive(shellId, commandId))) {
            if (msg.type === P.MSG.PIPELINE_OUTPUT) res.output.push(P.outputText(msg.xml));
            else if (msg.type === P.MSG.ERROR_RECORD) res.errors.push(P.errorId(msg.xml));
            else if (msg.type === P.MSG.PIPELINE_STATE) {
              const state = P.pipelineStateOf(msg.xml);
              if (state === P.PIPELINE_STATE.FAILED) res.errors.push(P.errorId(msg.xml));
              if ([P.PIPELINE_STATE.COMPLETED, P.PIPELINE_STATE.FAILED, P.PIPELINE_STATE.STOPPED].includes(state)) done = true;
            }
          }
        }
        results.push(res);
        await session.signalEnd(shellId, commandId);
      }
      return results;
    } finally {
      // Fermeture avec son propre délai : un shell abandonné compte dans les quotas WinRM de l'hôte.
      if (shellId) await session.remove(shellId, AbortSignal.timeout(CLEANUP_TIMEOUT_MS)).catch(() => {});
      session.close();
    }
  }

  /** Empreinte SHA-256 (hex) du certificat TLS présenté, sans authentification : pour l'épingler en configuration. */
  function certFingerprint({ host, port = 5986, timeoutMs = 10_000 }) {
    assertHost(host); assertPort(port, 5986);
    return new Promise((resolve, reject) => {
      const socket = tls.connect({ host, port, rejectUnauthorized: false, ...(isIP(host) ? {} : { servername: host }) }, () => {
        const raw = socket.getPeerCertificate()?.raw;
        socket.destroy();
        if (raw) resolve(createHash('sha256').update(raw).digest('hex'));
        else reject(new ConnectorError('TLS', 'certificat indisponible'));
      });
      socket.setTimeout(timeoutMs, () => { socket.destroy(); reject(new ConnectorError('TIMEOUT', 'délai dépassé')); });
      socket.once('error', () => reject(new ConnectorError('CONNECT', 'connexion impossible')));
    });
  }

  return { run, certFingerprint };
}
