/** Forme d'un fichier sur le disque, à restituer à l'enregistrement. */
export interface TextFormat { bom: boolean; crlf: boolean }

const BOM = '﻿';

/**
 * Contenu brut → texte d'édition (lignes séparées par `\n`). Le CRLF n'est converti que s'il est uniforme :
 * des fins de ligne mélangées restent telles quelles, pour ne pas réécrire des lignes non touchées.
 */
export function decode(raw: string): TextFormat & { text: string } {
  const bom = raw.startsWith(BOM);
  const body = bom ? raw.slice(1) : raw;
  const crlf = body.includes('\r\n') && !/(^|[^\r])\n/.test(body);
  return { bom, crlf, text: crlf ? body.replaceAll('\r\n', '\n') : body };
}

export function encode(text: string, f: TextFormat): string {
  return (f.bom ? BOM : '') + (f.crlf ? text.replaceAll('\n', '\r\n') : text);
}
