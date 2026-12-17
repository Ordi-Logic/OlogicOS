import { ToolError } from './cidr';

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const utf8 = (bytes: Uint8Array) => { try { return dec.decode(bytes); } catch { throw new ToolError('notUtf8'); } };

export function base64Encode(text: string): string {
  let bin = '';
  for (const b of enc.encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}
export function base64Decode(text: string): string {
  const t = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  let bin: string;
  try { bin = atob(t); } catch { throw new ToolError('invalidBase64'); }
  return utf8(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
export function urlEncode(text: string): string {
  try { return encodeURIComponent(text); } catch { throw new ToolError('invalidUrlEncoding'); }
}
export function urlDecode(text: string): string {
  try { return decodeURIComponent(text); } catch { throw new ToolError('invalidUrlEncoding'); }
}
const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const htmlEncode = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]);
/** Les `<` sont neutralisés avant analyse : seules les entités sont interprétées, jamais de balises. */
export const htmlDecode = (text: string): string =>
  new DOMParser().parseFromString(`<!doctype html><textarea>${text.replace(/</g, '&lt;')}</textarea>`, 'text/html').querySelector('textarea')!.value;
export const hexEncode = (text: string): string => Array.from(enc.encode(text), (b) => b.toString(16).padStart(2, '0')).join('');
export function hexDecode(text: string): string {
  const t = text.replace(/0x/gi, '').replace(/[\s:]/g, '');
  if (t.length % 2 || /[^0-9a-f]/i.test(t)) throw new ToolError('invalidHex');
  return utf8(Uint8Array.from(t.match(/../g) ?? [], (h) => parseInt(h, 16)));
}
