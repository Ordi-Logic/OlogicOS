import { ToolError } from './cidr';

export function macFormats(input: string) {
  const t = input.trim();
  if (!/^([0-9a-f]{12}|[0-9a-f]{2}([:-])([0-9a-f]{2}\2){4}[0-9a-f]{2}|([0-9a-f]{4}\.){2}[0-9a-f]{4})$/i.test(t)) throw new ToolError('invalidMac');
  const hex = t.replace(/[:.-]/g, '').toLowerCase();
  const pairs = hex.match(/../g)!;
  return {
    colon: pairs.join(':').toUpperCase(),
    hyphen: pairs.join('-'),
    cisco: hex.match(/.{4}/g)!.join('.'),
    bare: hex.toUpperCase(),
  };
}
