// Transport WS-Management (SOAP sur HTTP(S)) pour une session PSRP. NTLM authentifie la CONNEXION :
// une session = un agent keep-alive à un seul socket, et le message type 3 ne part que sur le socket qui a reçu le défi.
import http from 'node:http';
import https from 'node:https';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { ConnectorError } from '../errors.js';
import { negotiateMessage, authenticateMessage } from './ntlm.js';

const NS = [
  'xmlns:s="http://www.w3.org/2003/05/soap-envelope"',
  'xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing"',
  'xmlns:w="http://schemas.dmtf.org/wbem/wsman/1/wsman.xsd"',
  'xmlns:p="http://schemas.microsoft.com/wbem/wsman/1/wsman.xsd"',
  'xmlns:rsp="http://schemas.microsoft.com/wbem/wsman/1/windows/shell"',
].join(' ');
const SHELL = 'http://schemas.microsoft.com/wbem/wsman/1/windows/shell';
const ACTIONS = {
  Create: 'http://schemas.xmlsoap.org/ws/2004/09/transfer/Create', Delete: 'http://schemas.xmlsoap.org/ws/2004/09/transfer/Delete',
  Command: `${SHELL}/Command`, Receive: `${SHELL}/Receive`, Send: `${SHELL}/Send`, Signal: `${SHELL}/Signal`,
};
const OPERATION_TIMEOUT_FAULT = '2150858793';

const sha256 = (b) => createHash('sha256').update(b).digest();
export const normalizePin = (fp) => String(fp).trim().replace(/^sha256:/i, '').replaceAll(':', '').toLowerCase();

/** Empreinte de channel binding : hachage de la signature du certificat, SHA-256 au minimum (RFC 5929). */
function bindingHash(raw) {
  let alg = 'sha256';
  try {
    const sig = String(new X509Certificate(raw).signatureAlgorithm ?? '');
    if (/sha384/i.test(sig)) alg = 'sha384'; else if (/sha512/i.test(sig)) alg = 'sha512';
  } catch { /* SHA-256 */ }
  return createHash(alg).update(raw).digest();
}

function mapNetError(e) {
  if (e instanceof ConnectorError) return e;
  const code = e.code ?? e.cause?.code ?? '';
  if (e.name === 'TimeoutError' || e.name === 'AbortError' || code === 'ABORT_ERR' || code === 'ETIMEDOUT') return new ConnectorError('TIMEOUT', 'WinRM : délai dépassé', { cause: e });
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL|EPROTO/.test(code)) return new ConnectorError('TLS', `WinRM : TLS refusé (${code})`, { cause: e });
  return new ConnectorError('CONNECT', `WinRM : connexion impossible (${code || 'erreur réseau'})`, { cause: e });
}

/** Classe une réponse SOAP en erreur. Seuls des codes sortent : le texte du fault reste côté connecteur. */
function faultError(status, body) {
  const code = /<f:WSManFault[^>]*\bCode="(\d+)"/.exec(body)?.[1] ?? null;
  if (code === '5' || /AccessDenied/.test(body)) return new ConnectorError('AUTH', 'WinRM : accès refusé');
  if (['2150858738', '2150858752', '2150859027', '2150858843'].includes(code) || /DestinationUnreachable|InvalidResourceURI/.test(body)) return new ConnectorError('NOT_FOUND', 'WinRM : point de terminaison PowerShell introuvable');
  return new ConnectorError('PROTOCOL', `WinRM : HTTP ${status}${code ? ` (fault ${code})` : ''}`);
}

export function createWsmanSession(target, { resourceUri, signal, maxBytes = 8 * 1024 * 1024 }) {
  const tls = target.useSsl !== false;
  const lib = tls ? https : http;
  const pin = target.certSha256 ? normalizePin(target.certSha256) : null;
  const agent = new lib.Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  const hostPart = target.host.includes(':') && !target.host.startsWith('[') ? `[${target.host}]` : target.host;
  const url = `${tls ? 'https' : 'http'}://${hostPart}:${target.port}/wsman`;
  const sessionId = `uuid:${randomUUID().toUpperCase()}`;
  let authedSocket = null;
  let certSha256 = null;

  function post(body, { authorization, sig }) {
    return new Promise((resolve, reject) => {
      const req = lib.request(url, {
        method: 'POST', agent, signal: sig,
        ...(tls ? { rejectUnauthorized: !(target.insecure || pin) } : {}),
        headers: { 'Content-Type': 'application/soap+xml;charset=UTF-8', 'Content-Length': Buffer.byteLength(body), Connection: 'Keep-Alive', ...(authorization ? { Authorization: authorization } : {}) },
      }, (res) => {
        const socket = res.socket;
        const cert = tls ? socket.getPeerCertificate?.()?.raw ?? null : null;
        const chunks = []; let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) { req.destroy(new ConnectorError('TOO_LARGE', `WinRM : réponse > ${maxBytes} octets`)); return; }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), socket, cert }));
        res.on('error', (e) => reject(mapNetError(e)));
      });
      req.on('error', (e) => reject(mapNetError(e)));
      req.end(body);
    });
  }

  function schemeFor(header) {
    const offered = String(header ?? '');
    if (target.auth === 'ntlm' && /(^|,)\s*NTLM\b/i.test(offered)) return 'NTLM';
    return 'Negotiate';
  }

  async function authenticated(body, sig) {
    if (authedSocket && !authedSocket.destroyed) {
      const r = await post(body, { sig });
      if (r.status !== 401) return r;
    }
    authedSocket = null;
    const type1 = negotiateMessage();
    let scheme = 'Negotiate';
    let first = await post('', { authorization: `${scheme} ${type1.toString('base64')}`, sig });
    const re = () => new RegExp(`(?:^|,)\\s*${scheme}\\s+([A-Za-z0-9+/=]+)`, 'i').exec(String(first.headers['www-authenticate'] ?? ''));
    if (first.status === 401 && !re() && schemeFor(first.headers['www-authenticate']) === 'NTLM') {
      scheme = 'NTLM';
      first = await post('', { authorization: `NTLM ${type1.toString('base64')}`, sig });
    }
    const m = re();
    if (first.status !== 401 || !m) throw new ConnectorError('AUTH', 'WinRM : le serveur ne propose pas NTLM/Negotiate');
    if (tls) {
      if (!first.cert) throw new ConnectorError('TLS', 'WinRM : certificat serveur indisponible');
      certSha256 = sha256(first.cert).toString('hex');
      // Vérifié AVANT d'envoyer la réponse NTLM : rien de dérivé du mot de passe ne part vers un certificat inattendu.
      if (pin && certSha256 !== pin) throw new ConnectorError('HOST_KEY', 'WinRM : empreinte du certificat différente de celle épinglée');
    }
    const type3 = authenticateMessage({
      negotiate: type1, challenge: Buffer.from(m[1], 'base64'), username: target.username, password: target.password,
      certHash: tls ? bindingHash(first.cert) : null,
    });
    if (first.socket.destroyed) throw new ConnectorError('CONNECT', 'WinRM : connexion fermée pendant l\'authentification');
    const r = await post(body, { authorization: `${scheme} ${type3.toString('base64')}`, sig });
    if (r.socket !== first.socket) throw new ConnectorError('PROTOCOL', 'WinRM : la connexion a changé pendant l\'authentification');
    if (r.status === 401) throw new ConnectorError('AUTH', 'WinRM : identifiants refusés');
    authedSocket = r.socket;
    return r;
  }

  function envelope(action, { shellId, options = '', body }) {
    return `<s:Envelope ${NS}><s:Header>`
      + `<a:To>${url.replace(/&/g, '&amp;')}</a:To>`
      + `<w:ResourceURI s:mustUnderstand="true">${resourceUri}</w:ResourceURI>`
      + '<a:ReplyTo><a:Address s:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous</a:Address></a:ReplyTo>'
      + `<a:Action s:mustUnderstand="true">${ACTIONS[action]}</a:Action>`
      + '<w:MaxEnvelopeSize s:mustUnderstand="true">153600</w:MaxEnvelopeSize>'
      + `<a:MessageID>uuid:${randomUUID().toUpperCase()}</a:MessageID>`
      + '<w:Locale xml:lang="en-US" s:mustUnderstand="false" /><p:DataLocale xml:lang="en-US" s:mustUnderstand="false" />'
      + `<p:SessionId s:mustUnderstand="false">${sessionId}</p:SessionId>`
      + '<w:OperationTimeout>PT20S</w:OperationTimeout>'
      + (shellId ? `<w:SelectorSet><w:Selector Name="ShellId">${shellId}</w:Selector></w:SelectorSet>` : '')
      + options
      + `</s:Header><s:Body>${body}</s:Body></s:Envelope>`;
  }

  async function call(action, opts, sig = signal) {
    const r = await authenticated(envelope(action, opts), sig);
    if (r.status === 200) return r.body;
    if (action === 'Receive' && r.body.includes(OPERATION_TIMEOUT_FAULT)) return null; // rien à lire pour l'instant
    throw faultError(r.status, r.body);
  }

  const id = (v) => {
    if (!/^[0-9A-Fa-f-]{36}$/.test(String(v ?? ''))) throw new ConnectorError('PROTOCOL', 'WinRM : identifiant invalide dans la réponse');
    return v;
  };

  return {
    get certSha256() { return certSha256; },
    async create(shellId, creation) {
      const body = await call('Create', {
        options: '<w:OptionSet xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" s:mustUnderstand="true"><w:Option Name="protocolversion" MustComply="true">2.3</w:Option></w:OptionSet>',
        body: `<rsp:Shell ShellId="${shellId}"><rsp:InputStreams>stdin pr</rsp:InputStreams><rsp:OutputStreams>stdout</rsp:OutputStreams><creationXml xmlns="http://schemas.microsoft.com/powershell">${creation.toString('base64')}</creationXml></rsp:Shell>`,
      });
      return id(/<w:Selector Name="ShellId">([^<]+)</.exec(body)?.[1] ?? shellId);
    },
    async command(shellId, commandId, fragments) {
      const [first, ...rest] = fragments;
      const body = await call('Command', { shellId, body: `<rsp:CommandLine CommandId="${commandId}"><rsp:Command></rsp:Command><rsp:Arguments>${first.toString('base64')}</rsp:Arguments></rsp:CommandLine>` });
      const cid = id(/<rsp:CommandId>([^<]+)</.exec(body)?.[1] ?? commandId);
      for (const f of rest) await call('Send', { shellId, body: `<rsp:Send><rsp:Stream Name="stdin" CommandId="${cid}">${f.toString('base64')}</rsp:Stream></rsp:Send>` });
      return cid;
    },
    /** Octets PSRP reçus (vide si le délai d'opération est écoulé sans donnée). */
    async receive(shellId, commandId = null) {
      const body = await call('Receive', {
        shellId,
        options: '<w:OptionSet><w:Option Name="WSMAN_CMDSHELL_OPTION_KEEPALIVE">TRUE</w:Option></w:OptionSet>',
        body: `<rsp:Receive><rsp:DesiredStream${commandId ? ` CommandId="${commandId}"` : ''}>stdout</rsp:DesiredStream></rsp:Receive>`,
      });
      if (body === null) return Buffer.alloc(0);
      return Buffer.concat([...body.matchAll(/<rsp:Stream\b[^>]*?(?:\/>|>([^<]*)<\/rsp:Stream>)/g)].map((m) => Buffer.from(m[1] ?? '', 'base64')));
    },
    async signalEnd(shellId, commandId, sig) {
      await call('Signal', { shellId, body: `<rsp:Signal CommandId="${commandId}"><rsp:Code>${SHELL}/signal/terminate</rsp:Code></rsp:Signal>` }, sig);
    },
    async remove(shellId, sig) { await call('Delete', { shellId, body: '' }, sig); },
    close() { agent.destroy(); },
  };
}
