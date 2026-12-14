// Persistance (mod_network_topology_{layouts,snapshots,state,actions}) — jamais d'autre collection.
const empty = () => ({ positions: {}, manualNodes: [], manualEdges: [], groups: [], collapsed: [], layoutMode: 'hierarchical', rev: 0 });
export function createStore(ctx) {
  const col = (n) => ctx.db.collection(n);
  return {
    async getLayout(scope) { const d = await col('layouts').findOne({ _id: scope }); return d ?? { _id: scope, ...empty() }; },
    /** Compare-and-set sur `rev` : renvoie null si une autre session a écrit entre-temps. */
    async saveLayout(scope, layout, expectedRev) {
      const rev = (Number(expectedRev) || 0) + 1;
      const doc = { positions: layout.positions, manualNodes: layout.manualNodes, manualEdges: layout.manualEdges, groups: layout.groups, collapsed: layout.collapsed, layoutMode: layout.layoutMode, rev, updatedAt: new Date() };
      if (expectedRev === 0 || expectedRev == null) {
        const cur = await col('layouts').findOne({ _id: scope });
        if (cur && (cur.rev ?? 0) !== 0) return null;
        await col('layouts').updateOne({ _id: scope }, { $set: doc }, { upsert: true });
        return doc;
      }
      const r = await col('layouts').updateOne({ _id: scope, rev: expectedRev }, { $set: doc });
      return (r?.matchedCount ?? r?.modifiedCount ?? 0) ? doc : null;
    },
    async saveSnapshot(graph) { await col('snapshots').updateOne({ _id: 'last' }, { $set: { graph, ts: new Date() } }, { upsert: true }); },
    async loadSnapshot() { return (await col('snapshots').findOne({ _id: 'last' }))?.graph ?? null; },
    async getState() { return (await col('state').findOne({ _id: 'prev' })) ?? { _id: 'prev', nodes: null, edges: null }; },
    async saveState(st) { await col('state').updateOne({ _id: 'prev' }, { $set: st }, { upsert: true }); },
    async audit(user, action, target, result) { try { await col('actions').insertOne({ ts: new Date(), user: user ?? null, action, target, result }); } catch { /* best-effort */ } },
    async upsertKnown(items) {
      for (const i of items) await col('known_nodes').updateOne({ _id: i.key }, { $set: { node: i.node, edge: i.edge, lastSeenAt: i.seenAt }, $setOnInsert: { firstSeenAt: i.seenAt } }, { upsert: true });
    },
    async listKnown() { return (await col('known_nodes').find({}).toArray()).map((d) => ({ key: d._id, node: d.node, edge: d.edge, lastSeenAt: d.lastSeenAt })); },
    async purge(retentionDays = 14) {
      await col('actions').deleteMany({ ts: { $lt: new Date(Date.now() - 30 * 86_400_000) } });
      await col('known_nodes').deleteMany({ lastSeenAt: { $lt: Date.now() - retentionDays * 86_400_000 } });
    },
  };
}
export const layoutScope = (user, scope) => (scope === 'user' && user?.id ? `user:${user.id}` : 'global');
