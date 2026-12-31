// The lesson editor: shows the file so far (with code from skipped parts folded away), lets the
// learner type only inside the highlighted zone, and blocks paste and drop.
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { EditorState, Prec, RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers, WidgetType, type DecorationSet } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { Language } from '../../../shared/lesson';
import { plural } from '../../../shared/messages';
import { languageSupport } from './languages';

export type TypingEditorHandle = {
  /** The text inside the editable zone. */
  typed(): string;
  /** Underlines the character at `offset` inside the zone (or marks the spot if something is missing). */
  markError(offset: number): void;
  /** Puts the cursor in the editor. */
  focus(): void;
};

type Handlers = { onCheck(): void; onBlocked(reason: 'paste' | 'locked'): void; onEdit(): void };
type Props = Handlers & {
  before: string[];
  current: string[]; // lines an edit step replaces; empty when adding code
  after: string[];
  filled?: { before: boolean[]; after: boolean[] }; // which of those lines were filled in, from parts the learner asked to skip
  indent: string; // indentation to start the new code with
  unit: string; // one level of indentation: some spaces, or a tab
  language: Language;
  autoFocus: boolean; // focus the editor when it appears
  answer?: boolean; // a small editor for a short code answer
};
type Zone = { from: number; to: number };

const zoneLine = Decoration.line({ class: 'cm-zone' });
const lockedLine = Decoration.line({ class: 'cm-locked' });
const setError = StateEffect.define<number | null>();

/** A blinking bar that marks where code is missing. */
class MissingMarker extends WidgetType {
  /** Creates the marker element. */
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-missing';
    el.setAttribute('role', 'img'); // so that its label is read
    el.setAttribute('aria-label', 'Something is missing here');
    return el;
  }
}

/** Underlines the wrong character, or puts a marker where something is missing. */
function errorDecoration(state: EditorState, pos: number): DecorationSet {
  const [ch] = new Intl.Segmenter().segment(state.doc.sliceString(pos, state.doc.lineAt(pos).to)); // all of an emoji, or a letter with its accent
  if (ch) return Decoration.set([Decoration.mark({ class: 'cm-wrong' }).range(pos, pos + ch.segment.length)]);
  return Decoration.set([Decoration.widget({ widget: new MissingMarker(), side: 1 }).range(pos)]);
}

const errorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) if (e.is(setError)) return e.value === null ? Decoration.none : errorDecoration(tr.state, e.value);
    return tr.docChanged ? Decoration.none : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** One line that stands for lines filled in from a part the learner asked to skip. */
class FilledIn extends WidgetType {
  /** Creates the line for a number of lines. */
  constructor(readonly count: number) {
    super();
  }
  /** Says whether another widget looks the same. */
  eq(other: FilledIn): boolean {
    return other.count === this.count;
  }
  /** Creates the line's element. */
  toDOM(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'cm-filled';
    el.textContent = `⋯ ${plural(this.count, 'line')} filled in`;
    return el;
  }
}

/** Folds away the lines that were filled in; `filled` says which lines of the document those are. */
function foldFilled(filled: boolean[]): Extension {
  return StateField.define<DecorationSet>({
    create: ({ doc }) => {
      const folds = [];
      for (let first = 0; first < doc.lines; first++) {
        if (!filled[first]) continue;
        let end = first + 1;
        while (filled[end]) end++;
        folds.push(Decoration.replace({ widget: new FilledIn(end - first), block: true }).range(doc.line(first + 1).from, doc.line(end).to));
        first = end;
      }
      return Decoration.set(folds);
    },
    update: (folds, tr) => folds.map(tr.changes),
    provide: (field) => [EditorView.decorations.from(field), EditorView.atomicRanges.of((view) => view.state.field(field))],
  });
}

export const vscodeTheme = EditorView.theme({
  '&': {
    color: 'var(--vscode-editor-foreground)',
    backgroundColor: 'var(--vscode-editor-background)',
    fontSize: 'var(--vscode-editor-font-size, 14px)',
    height: '100%',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--vscode-editor-font-family, monospace)', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--vscode-editorCursor-foreground)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--vscode-editorCursor-foreground)', borderLeftWidth: '2px' },
  // As long as CodeMirror's own rule for an editor with focus, whose pale color would win otherwise.
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--selection)',
  },
  '.cm-gutters': { backgroundColor: 'var(--vscode-editor-background)', color: 'var(--vscode-editorLineNumber-foreground)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'var(--vscode-editor-lineHighlightBackground, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--vscode-editorLineNumber-activeForeground)' },
  // The same for matching brackets. The themes of Learn to Code! have no colors of VS Code's for them.
  '&.cm-focused .cm-matchingBracket, .cm-matchingBracket': {
    backgroundColor: 'var(--vscode-editorBracketMatch-background, var(--selection))',
    outline: '1px solid var(--vscode-editorBracketMatch-border, var(--border))',
  },
});

/** Builds the editor extensions for one step: the editable zone, paste/drop blocking, highlighting, indentation and Ctrl+Enter. */
function typingExtensions(zone: Zone, language: Language, unit: string, handlers: Handlers, answer: boolean): { extensions: Extension[]; zoneField: StateField<Zone> } {
  const zoneField = StateField.define<Zone>({
    create: () => zone,
    // Typing at either edge of the zone stays inside it.
    update: (z, tr) => (tr.docChanged ? { from: tr.changes.mapPos(z.from, -1), to: tr.changes.mapPos(z.to, 1) } : z),
  });
  const zoneDecorations = EditorView.decorations.compute([zoneField, 'doc'], (state) => {
    const { from, to } = state.field(zoneField);
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(to).number;
    const builder = new RangeSetBuilder<Decoration>();
    for (let n = 1; n <= state.doc.lines; n++) builder.add(state.doc.line(n).from, state.doc.line(n).from, n >= first && n <= last ? zoneLine : lockedLine);
    return builder.finish();
  });
  const guard = EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    if (tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop')) {
      handlers.onBlocked('paste');
      return [];
    }
    const z = tr.startState.field(zoneField);
    let outside = false;
    tr.changes.iterChangedRanges((fromA, toA) => {
      if (fromA < z.from || toA > z.to) outside = true;
    });
    if (!outside) return tr;
    handlers.onBlocked('locked');
    return [];
  });
  const nonce = document.getElementById('root')?.dataset.nonce;
  const extensions: Extension[] = [
    lineNumbers(),
    highlightActiveLine(),
    drawSelection(),
    history(),
    indentOnInput(),
    bracketMatching(),
    syntaxHighlighting(classHighlighter),
    languageSupport(language, answer) ?? [],
    vscodeTheme,
    EditorState.tabSize.of(unit === '\t' ? 4 : unit.length),
    indentUnit.of(unit),
    Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => (handlers.onCheck(), true) }])),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    zoneField,
    zoneDecorations,
    errorField,
    guard,
    EditorView.domEventHandlers({
      paste: (e) => (e.preventDefault(), handlers.onBlocked('paste'), true),
      drop: (e) => (e.preventDefault(), handlers.onBlocked('paste'), true),
    }),
    EditorView.updateListener.of((u) => u.docChanged && handlers.onEdit()),
    EditorView.contentAttributes.of({
      'aria-label': answer ? 'Your answer, as code. Press Ctrl+Enter to check it. Press Escape, then Tab to leave the editor.' : 'Code editor. Type the new code on the highlighted lines. Press Escape, then Tab to leave the editor.',
      spellcheck: 'false',
      autocorrect: 'off',
      autocapitalize: 'off',
    }),
    nonce ? EditorView.cspNonce.of(nonce) : [],
  ];
  return { extensions, zoneField };
}

/** CodeMirror editor for one step; mount a new one (with a new `key`) for each step. */
export const TypingEditor = forwardRef<TypingEditorHandle, Props>(function TypingEditor(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const zoneField = useRef<StateField<Zone> | null>(null);
  const handlers = useRef<Handlers>(props);
  handlers.current = props; // the editor lives across renders, so it calls the latest handlers

  useEffect(() => {
    const zoneText = props.current.length ? props.current.join('\n') : props.indent;
    const head = props.before.length ? `${props.before.join('\n')}\n` : '';
    const tail = props.after.length ? `\n${props.after.join('\n')}` : '';
    const zone = { from: head.length, to: head.length + zoneText.length };
    const setup = typingExtensions(
      zone,
      props.language,
      props.unit,
      {
        onCheck: () => handlers.current.onCheck(),
        onBlocked: (reason) => handlers.current.onBlocked(reason),
        onEdit: () => handlers.current.onEdit(),
      },
      !!props.answer,
    );
    zoneField.current = setup.zoneField;
    const { before = [], after = [] } = props.filled ?? {};
    const folds = foldFilled([...before, ...zoneText.split('\n').map(() => false), ...after]);
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({ doc: head + zoneText + tail, selection: { anchor: zone.to }, extensions: [...setup.extensions, folds] }),
    });
    editor.dispatch({ effects: EditorView.scrollIntoView(zone.from, { y: 'center' }) });
    if (props.autoFocus) editor.focus();
    view.current = editor;
    if (import.meta.env.DEV) Object.assign(window, { __editor: editor });
    return () => editor.destroy();
  }, []); // one editor per step: the parent remounts it with a new key

  useImperativeHandle(ref, () => ({
    focus: () => view.current!.focus(),
    typed() {
      const state = view.current!.state;
      const z = state.field(zoneField.current!);
      return state.sliceDoc(z.from, z.to);
    },
    markError(offset) {
      const editor = view.current!;
      const z = editor.state.field(zoneField.current!);
      const pos = Math.min(z.from + offset, z.to);
      editor.dispatch({ selection: { anchor: pos }, effects: [setError.of(pos), EditorView.scrollIntoView(pos, { y: 'center' })] });
      editor.focus();
    },
  }));

  return <div className={props.answer ? 'editor answer' : 'editor'} ref={host} />;
});
