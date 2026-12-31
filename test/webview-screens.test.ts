import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReferenceCode } from '../webview/src/editor/ReferenceCode';
import { vscodeTheme } from '../webview/src/editor/TypingEditor';

describe('code to type', () => {
  it('shows code whose brackets are nested too deeply to color', () => {
    const code = `a: ${'['.repeat(50_000)}`;
    const html = renderToStaticMarkup(createElement(ReferenceCode, { code, language: 'yaml' }));
    expect(html.replace(/<[^>]*>/g, '')).toBe(code);
  });
});

describe('editor colors', () => {
  it('beats CodeMirror’s own colors in an editor with focus', () => {
    const rules = EditorState.create({ extensions: [vscodeTheme] }).facet(EditorView.styleModule).map((m) => m.getRules()).join('\n');
    expect(rules).toMatch(/\.cm-focused > \.cm-scroller > \.cm-selectionLayer \.cm-selectionBackground[^{]*\{background-color: var\(--selection\)/);
    expect(rules).toMatch(/\.cm-focused \.cm-matchingBracket[^{]*\{background-color: var\(--vscode-editorBracketMatch-background, var\(--selection\)\)/);
  });
});

describe('the day a lesson was last opened', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('counts a day of 23 hours, when the clocks change, as a day', async () => {
    vi.stubGlobal('acquireVsCodeApi', () => ({ postMessage: () => {} }));
    vi.stubGlobal('window', new EventTarget());
    const { relativeDay } = await import('../webview/src/screens/Home');
    process.env.TZ = 'Europe/Sofia';
    vi.useFakeTimers({ now: new Date('2026-03-30T12:00:00+03:00') });
    expect(relativeDay('2026-03-28T12:00:00+02:00')).toBe('2 days ago');
    expect(relativeDay('2026-03-29T12:00:00+03:00')).toBe('yesterday');
    expect(relativeDay('2026-03-30T00:30:00+03:00')).toBe('today');
  });
});
