import { PORTS, TLS_PORTS, APP_RULES, matchRule, describePort } from './signatures.js';

const MAX_TEXT = 256;
/** Texte non fiable → chaîne affichable bornée (jamais interprétée comme HTML côté UI). */
export const sanitize = (s, max = MAX_TEXT) => String(s ?? '').replace(/[^\x20-\x7e -￿]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function extractTitle(html) {
  const m = /<title[^>]*>([\s\S]{0,600}?)<\/title>/i.exec(String(html ?? '').slice(0, 262_144));
  return m ? sanitize(m[1].replace(/&amp;/g, '&').replace(/&lt;|&gt;|&quot;|&#39;/g, ' ')) : '';
}

/** Applique les règles à des faits collectés → { detectedApp, category, confidence } | null. */
export function identify(facts) {
  for (const r of APP_RULES) {
    if (matchRule(r, facts)) return { detectedApp: r.app, category: r.category, confidence: r.confidence ?? 'high' };
  }
  return null;
}

/** Faut-il tenter une requête HTTP(S) sur ce port ouvert ? */
export function isWebCandidate(port, banner) {
  if (PORTS[port]?.web) return true;
  if (PORTS[port]) return false; // service connu non web : on ne l'importune pas
  return !banner; // port inconnu muet : il attend peut-être une requête client
}

const schemesFor = (port) => (TLS_PORTS.has(port) ? ['https', 'http'] : ['http', 'https']);

/**
 * Identifie le service d'un port ouvert. Ne lève jamais.
 * deps : { net, rest } (ctx.connectors) ; probe : résultat de tcpProbe (banner éventuelle).
 */
export async function fingerprintPort(ip, port, probe, deps, { timeoutMs = 1500, signal } = {}) {
  const base = describePort(port);
  const facts = { port, banner: probe?.banner ? sanitize(probe.banner) : '', title: '', server: '', cert: '', body: '' };
  let webUrl = null; let httpStatus = null;
  const out = (extra = {}) => {
    const hit = identify(facts);
    const category = hit && (base.serviceName === 'unknown' || hit.confidence === 'high') ? hit.category : base.category;
    return {
      port, protocol: 'tcp', serviceName: base.serviceName, category, riskLevel: base.riskLevel,
      detectedApp: hit?.detectedApp ?? null, confidence: hit?.confidence ?? null,
      banner: facts.banner || null, title: facts.title || null, server: facts.server || null, cert: facts.cert || null,
      webUrl, httpStatus, ...extra,
    };
  };
  if (!facts.banner && !isWebCandidate(port, '') && deps.net && !signal?.aborted) {
    // Service connu non web (FTP, SMTP, SSH…) : la bannière n'a pas été lue par le scan de ports.
    try { const r = await deps.net.tcpProbe(ip, port, { timeoutMs, readBanner: true, signal }); if (r.banner) facts.banner = sanitize(r.banner); } catch { /* sans incidence */ }
  }
  if (!isWebCandidate(port, facts.banner) || signal?.aborted) return out();

  for (const scheme of schemesFor(port)) {
    if (signal?.aborted) break;
    try {
      const res = await deps.rest.request({
        baseUrl: `${scheme}://${ip}${(scheme === 'http' && port === 80) || (scheme === 'https' && port === 443) ? '' : `:${port}`}`,
        path: '', method: 'GET', timeoutMs, insecure: true, maxBytes: 256 * 1024, responseType: 'text',
      });
      const text = typeof res.body === 'string' ? res.body : '';
      facts.title = extractTitle(text);
      facts.server = sanitize(res.headers?.server ?? '', 128);
      facts.body = text.slice(0, 2048);
      httpStatus = res.status;
      webUrl = `${scheme}://${ip}:${port}/`;
      if (scheme === 'https') {
        try { const c = await deps.net.tlsCert(ip, port, { timeoutMs }); facts.cert = sanitize(`${c.subject} ${c.issuer} ${c.altNames}`, 512); } catch { /* certificat illisible : sans incidence */ }
      }
      break;
    } catch (e) {
      if (e.code === 'TOO_LARGE') { webUrl = `${scheme}://${ip}:${port}/`; break; } // c'est bien du web, juste trop gros
      // TLS/PROTOCOL/CONNECT/TIMEOUT : on tente l'autre schéma
    }
  }
  // Pas de réponse HTTP exploitable : service non web, aucune URL cliquable inventée.
  return out();
}
