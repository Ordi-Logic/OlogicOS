import { useEffect, useState } from 'react';
import { apiFetch } from '@ologicos/sdk';
import { base } from '../useJellyfin';

// Cache mémoire borné (dédoublonne aussi les requêtes simultanées). L'image arrive en data-URI JSON : la clé API
// reste côté serveur et la CSP (`img-src 'self' data:`) l'autorise.
const MAX = 80;
const cache = new Map<string, Promise<string | null>>();

function loadArt(instanceId: string, itemId: string, w: number, h: number): Promise<string | null> {
  const key = `${instanceId}|${itemId}|${w}x${h}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const p = apiFetch<{ dataUrl: string }>(`${base(instanceId)}/items/${encodeURIComponent(itemId)}/image?w=${w}&h=${h}`)
    .then((r) => r.dataUrl, () => { cache.delete(key); return null; });
  cache.set(key, p);
  if (cache.size > MAX) cache.delete(cache.keys().next().value as string);
  return p;
}

export default function JellyfinArt({ instanceId, itemId, alt, w = 160, h = 240, className = '' }: { instanceId: string; itemId: string | null; alt: string; w?: number; h?: number; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setSrc(null);
    if (itemId) void loadArt(instanceId, itemId, w, h).then((d) => { if (alive) setSrc(d); });
    return () => { alive = false; };
  }, [instanceId, itemId, w, h]);
  if (src) return <img src={src} alt={alt} loading="lazy" className={`rounded object-cover ${className}`} />;
  return <div role="img" aria-label={alt} className={`flex items-center justify-center rounded border border-hud-border bg-hud-surface text-xl text-hud-muted ${className}`}>{alt.trim().charAt(0).toUpperCase() || '▶'}</div>;
}
