// Une instance CodeMirror par onglet (l'historique d'annulation reste propre à chaque fichier).
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { linter, lintGutter } from '@codemirror/lint';
import { tags as t } from '@lezer/highlight';
import { loadLanguage } from './lib/languages';
import { kindOf, validate } from './lib/validate';

export interface EditorHandle {
  text(): string;
  /** Déclare `text` comme la version enregistrée (celle envoyée au serveur, pas forcément celle affichée depuis). */
  markSaved(text: string): void;
  replaceAll(text: string): void;
  focus(): void;
}

// Couleurs : uniquement les tokens du thème actif, qui change sans recréer l'éditeur.
const c = (name: string) => `var(--hud-${name})`;
const mix = (name: string, pct: number) => `color-mix(in srgb, var(--hud-${name}) ${pct}%, transparent)`;

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: c('series-4') },
  { tag: [t.string, t.special(t.string), t.attributeValue], color: c('series-2') },
  { tag: [t.number, t.bool, t.null, t.atom], color: c('series-3') },
  { tag: [t.comment, t.meta], color: c('muted'), fontStyle: 'italic' },
  { tag: [t.propertyName, t.definition(t.propertyName), t.attributeName], color: c('series-1') },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: c('series-6') },
  { tag: [t.typeName, t.className, t.namespace], color: c('series-3') },
  { tag: [t.tagName, t.angleBracket], color: c('series-5') },
  { tag: [t.regexp, t.escape], color: c('series-5') },
  { tag: t.heading, color: c('primary'), fontWeight: 'bold' },
  { tag: [t.link, t.url], color: c('series-6'), textDecoration: 'underline' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.inserted, color: c('ok') },
  { tag: t.deleted, color: c('danger') },
  { tag: t.invalid, color: c('danger') },
]);

const theme = EditorView.theme({
  '&': { height: '100%', color: c('text'), backgroundColor: 'transparent', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
  '.cm-content': { caretColor: c('primary') },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: c('primary') },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: mix('accent', 25) },
  '.cm-activeLine': { backgroundColor: mix('accent', 7) },
  '.cm-gutters': { backgroundColor: c('surface'), color: c('muted'), borderRight: `1px solid ${c('border')}` },
  '.cm-activeLineGutter': { backgroundColor: mix('accent', 12), color: c('text') },
  '.cm-selectionMatch': { backgroundColor: mix('accent', 15) },
  '.cm-searchMatch': { backgroundColor: mix('warn', 25) },
  '.cm-searchMatch-selected': { backgroundColor: mix('warn', 50) },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: mix('accent', 25) },
  '.cm-foldPlaceholder': { backgroundColor: mix('accent', 15), border: 'none', color: c('muted') },
  '.cm-panels, .cm-tooltip': { backgroundColor: c('surface-strong'), color: c('text'), borderColor: c('border') },
  '.cm-textfield': { backgroundColor: c('surface'), color: c('text'), border: `1px solid ${c('border')}` },
  '.cm-button': { backgroundImage: 'none', backgroundColor: mix('accent', 15), color: c('text'), border: `1px solid ${c('border')}` },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: mix('accent', 30), color: c('text') },
});

// Textes intégrés de CodeMirror (recherche, aller à la ligne) → clés i18n du module.
const PHRASES = {
  Find: 'find', Replace: 'replaceField', next: 'next', previous: 'previous', all: 'all', 'match case': 'matchCase',
  regexp: 'regexp', 'by word': 'byWord', replace: 'replace', 'replace all': 'replaceAll', close: 'close',
  'Go to line': 'gotoLine', go: 'go', 'No diagnostics': 'noDiagnostics',
};

interface Props {
  filename: string; initialText: string; language: string; readOnly: boolean; wrap: boolean;
  onDirty: (dirty: boolean) => void; onCursor: (line: number, col: number) => void; onSave: () => void;
}

// Séparateur fixé à \n : un \r isolé (fins de ligne mélangées) reste dans le texte au lieu d'être normalisé.
const textOf = (s: string) => Text.of(s.split('\n'));

const CodeEditor = forwardRef<EditorHandle, Props>(function CodeEditor(props, ref) {
  const { t: tr, i18n } = useTranslation('mod:file-editor');
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const saved = useRef<Text>(textOf(props.initialText));
  const dirty = useRef(false);
  const cb = useRef(props);
  cb.current = props;
  const comp = useRef({ lang: new Compartment(), lint: new Compartment(), ro: new Compartment(), wrap: new Compartment(), phrases: new Compartment() });

  const report = (doc: Text) => {
    const d = !doc.eq(saved.current);
    if (d !== dirty.current) { dirty.current = d; cb.current.onDirty(d); }
  };

  useEffect(() => {
    const k = comp.current;
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: saved.current,
        extensions: [
          keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { cb.current.onSave(); return true; } }]),
          basicSetup,
          EditorState.lineSeparator.of('\n'),
          EditorView.clipboardInputFilter.of((text) => text.replace(/\r\n?/g, '\n')),
          theme, syntaxHighlighting(highlight),
          k.lang.of([]), k.lint.of([]), k.ro.of([]), k.wrap.of([]), k.phrases.of([]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) report(u.state.doc);
            if (u.docChanged || u.selectionSet) {
              const head = u.state.selection.main.head;
              const line = u.state.doc.lineAt(head);
              cb.current.onCursor(line.number, head - line.from + 1);
            }
          }),
        ],
      }),
    });
    view.current = v;
    return () => { view.current = null; v.destroy(); };
  }, []);

  useEffect(() => {
    let stale = false;
    loadLanguage(props.language).then((support) => {
      if (!stale) view.current?.dispatch({ effects: comp.current.lang.reconfigure(support ?? []) });
    }, () => {});
    const kind = kindOf(props.language);
    view.current?.dispatch({
      effects: comp.current.lint.reconfigure(kind ? [lintGutter(), linter((v) => validate(kind, v.state.doc.toString(), props.filename).map((p) => ({ ...p, severity: 'error' as const })))] : []),
    });
    return () => { stale = true; };
  }, [props.language, props.filename]);

  useEffect(() => {
    view.current?.dispatch({ effects: comp.current.ro.reconfigure([EditorState.readOnly.of(props.readOnly)]) });
  }, [props.readOnly]);
  useEffect(() => {
    view.current?.dispatch({ effects: comp.current.wrap.reconfigure(props.wrap ? EditorView.lineWrapping : []) });
  }, [props.wrap]);
  useEffect(() => {
    const phrases = Object.fromEntries(Object.entries(PHRASES).map(([en, key]) => [en, tr(`codemirror.${key}`)]));
    view.current?.dispatch({ effects: comp.current.phrases.reconfigure(EditorState.phrases.of(phrases)) });
  }, [tr, i18n.language]);

  useImperativeHandle(ref, () => ({
    text: () => view.current?.state.doc.toString() ?? '',
    markSaved: (text) => { saved.current = textOf(text); if (view.current) report(view.current.state.doc); },
    replaceAll: (text) => {
      const v = view.current;
      if (v) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: textOf(text) } });
    },
    focus: () => view.current?.focus(),
  }), []);

  return <div ref={host} className="h-full min-h-0 overflow-hidden" data-testid="fe-code" />;
});

export default CodeEditor;
