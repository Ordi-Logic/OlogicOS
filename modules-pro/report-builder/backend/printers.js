// Imprimantes disponibles comme destination d'impression : lecture seule via les outils MCP du module `printers` (aucun import).
// → [{ instanceId, name, location, state: 'ready'|'printing'|'toner'|'error'|'offline'|'unknown', ready, printEnabled }]
export async function listPrinters(ctx) {
  if (!ctx.mcp) return [];
  const list = await ctx.mcp.callTool('ologicos_list_instances', { moduleId: 'printers' }, { actor: 'printers-list', readOnly: true });
  const instances = Array.isArray(list?.value) ? list.value.filter((i) => i.enabled !== false) : [];
  if (!instances.length) return [];
  const st = await ctx.mcp.callTool('printers_get_status', { instanceId: instances[0].instanceId }, { actor: 'printers-list', modules: ['printers'], readOnly: true }).catch(() => null);
  const by = new Map((st?.value?.printers ?? []).map((p) => [String(p.instanceId), p]));
  return instances.map((i) => {
    const p = by.get(String(i.instanceId));
    const state = !p ? 'unknown' : p.status === 'down' ? 'offline' : p.state;
    return { instanceId: String(i.instanceId), name: i.name, location: p?.location ?? null, state, ready: state === 'ready' || state === 'printing' || state === 'toner', printEnabled: p ? p.printEnabled !== false : true };
  }).filter((p) => p.printEnabled);
}
