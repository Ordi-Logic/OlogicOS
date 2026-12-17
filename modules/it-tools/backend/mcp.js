export async function dnsLookup(args, ctx) {
  const type = args.type ?? 'A';
  try {
    return { name: args.name, type, ...(await ctx.connectors.net.dnsQuery(args.name, type)) };
  } catch (e) {
    throw new Error(['INVALID_TARGET', 'TIMEOUT', 'DNS'].includes(e?.code) ? e.code : 'DNS');
  }
}
