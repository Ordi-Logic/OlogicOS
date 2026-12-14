import { IntegrationError } from '../errors.js';
import { clip } from './severity.js';

/** Délègue au module voip-ms via l'outil MCP interne (aucun import du module : couplage uniquement par nom d'outil configuré). */
export const create = (cfg, { callTool }) => ({
  async send(m) {
    if (!callTool) throw new IntegrationError('UNSUPPORTED');
    const text = clip(`${m.title}: ${m.message}`, 600);
    const targets = String(cfg.smsTo).split(/[,;]+/).map((s) => s.trim()).filter(Boolean).slice(0, 5);
    let failed = 0;
    for (const destination of targets) {
      const r = await callTool(cfg.toolName || 'voip_ms_send_sms', { instanceId: cfg.voipmsInstanceId, destination, message: text });
      if (!r?.found) throw new IntegrationError('UNSUPPORTED'); // module absent / non chargé
      if (r.isError) failed++;
    }
    if (failed) throw new IntegrationError('FAILED');
    return { ok: true };
  },
});
