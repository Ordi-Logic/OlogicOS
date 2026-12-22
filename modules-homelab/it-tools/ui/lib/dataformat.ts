import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import { ToolError } from './cidr';

export const FORMATS = ['json', 'yaml', 'xml'] as const;
export type Format = (typeof FORMATS)[number];

const XML_OPTS = { ignoreAttributes: false, attributeNamePrefix: '@_' } as const;

export function parseData(text: string, format: Format): unknown {
  if (!text.trim()) throw new ToolError('emptyInput');
  try {
    if (format === 'json') return JSON.parse(text);
    if (format === 'yaml') return parseYaml(text);
  } catch (e) {
    throw new ToolError(format === 'json' ? 'invalidJson' : 'invalidYaml', e instanceof Error ? e.message : '');
  }
  const ok = XMLValidator.validate(text);
  if (ok !== true) throw new ToolError('invalidXml', `${ok.err.line}:${ok.err.col} ${ok.err.msg}`);
  // Valeurs gardées en texte : « 007 » ne doit pas devenir 7.
  return new XMLParser({ ...XML_OPTS, parseTagValue: false, parseAttributeValue: false }).parse(text);
}

export function serializeData(value: unknown, format: Format, indent: number): string {
  try {
    if (format === 'json') return JSON.stringify(value, null, indent || undefined);
    if (format === 'yaml') return stringifyYaml(value, indent ? { indent } : { collectionStyle: 'flow', lineWidth: 0 }).trimEnd();
    let doc = value;
    const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).filter((k) => k !== '?xml') : [];
    // Un document XML n'a qu'une racine.
    if (keys.length !== 1 || Array.isArray((value as Record<string, unknown>)[keys[0]])) doc = { root: Array.isArray(value) ? { item: value } : value };
    return String(new XMLBuilder({ ...XML_OPTS, format: indent > 0, indentBy: ' '.repeat(indent) }).build(doc)).trimEnd();
  } catch (e) {
    throw new ToolError('conversionFailed', e instanceof Error ? e.message : '');
  }
}
