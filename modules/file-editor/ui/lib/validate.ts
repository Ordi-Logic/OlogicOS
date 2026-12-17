import { applyEdits, format as formatJsonEdits, parse as parseJson, printParseErrorCode, type ParseError } from 'jsonc-parser';
import { parseAllDocuments } from 'yaml';
import { XMLValidator } from 'fast-xml-parser';
import formatXmlText from 'xml-formatter';

export type StructuredKind = 'json' | 'yaml' | 'xml';
export interface Problem { from: number; to: number; message: string }

export function kindOf(language: string): StructuredKind | null {
  return language === 'JSON' ? 'json' : language === 'YAML' ? 'yaml' : language === 'XML' ? 'xml' : null;
}

/** Commentaires et virgules finales admis seulement pour .jsonc / .json5. */
const lenientJson = (filename: string) => /\.(jsonc|json5)$/i.test(filename);

function offsetOf(text: string, line: number, col: number): number {
  let at = 0;
  for (let l = 1; l < line; l++) {
    const next = text.indexOf('\n', at);
    if (next < 0) break;
    at = next + 1;
  }
  return Math.min(text.length, at + Math.max(0, col - 1));
}
const clamp = (text: string, from: number, to: number, message: string): Problem => {
  const a = Math.min(Math.max(0, from), text.length);
  return { from: a, to: Math.min(Math.max(a, to), text.length), message };
};

export function validate(kind: StructuredKind, text: string, filename = ''): Problem[] {
  if (!text.trim()) return [];
  if (kind === 'json') {
    const errors: ParseError[] = [];
    const lenient = lenientJson(filename);
    parseJson(text, errors, { disallowComments: !lenient, allowTrailingComma: lenient });
    return errors.map((e) => clamp(text, e.offset, e.offset + e.length, printParseErrorCode(e.error)));
  }
  if (kind === 'yaml') {
    const docs = parseAllDocuments(text);
    if (!Array.isArray(docs)) return [];
    return docs.flatMap((d) => d.errors.map((e) => clamp(text, e.pos[0], e.pos[1], e.message.split('\n')[0] ?? e.code)));
  }
  const res = XMLValidator.validate(text, { allowBooleanAttributes: true });
  if (res === true) return [];
  const at = offsetOf(text, res.err.line, res.err.col);
  return [clamp(text, at, at + 1, res.err.msg)];
}

/** Texte reformaté. Lève si le document est invalide : on ne reformate jamais ce qu'on n'a pas compris. */
export function formatText(kind: StructuredKind, text: string, filename = ''): string {
  if (!text.trim()) return text;
  if (validate(kind, text, filename).length) throw new Error('INVALID');
  if (kind === 'json') return applyEdits(text, formatJsonEdits(text, undefined, { tabSize: 2, insertSpaces: true, eol: '\n' }));
  if (kind === 'yaml') {
    const docs = parseAllDocuments(text);
    if (!Array.isArray(docs)) return text;
    return docs.map((d) => d.toString({ lineWidth: 0 })).join('');
  }
  const out = formatXmlText(text, { indentation: '  ', collapseContent: true, lineSeparator: '\n' });
  return text.endsWith('\n') ? `${out}\n` : out;
}
