import { describe, expect, it } from 'vitest';
import { checkTyped } from '../shared/codeCheck';

describe('checkTyped', () => {
  it('passes an exact match', () => {
    expect(checkTyped('const a = 1;', 'const a = 1;', 'javascript')).toEqual({ ok: true, lenient: false });
  });

  it('ignores indentation, trailing spaces, repeated spaces and blank lines', () => {
    const expected = 'function add(a, b) {\n  return a + b;\n}';
    const typed = '\nfunction  add(a, b) {   \n\n        return a + b;\n}\n';
    expect(checkTyped(typed, expected, 'javascript')).toEqual({ ok: true, lenient: false });
  });

  it('treats single and double quotes the same, with a note', () => {
    expect(checkTyped("let s = 'hi';", 'let s = "hi";', 'javascript')).toEqual({ ok: true, lenient: true });
    expect(checkTyped("<p class='box'>", '<p class="box">', 'html')).toEqual({ ok: true, lenient: true });
  });

  it('ignores a missing trailing semicolon in JavaScript only', () => {
    expect(checkTyped('let x = 1', 'let x = 1;', 'javascript')).toEqual({ ok: true, lenient: true });
    expect(checkTyped('color: red', 'color: red;', 'css')).toMatchObject({ ok: false });
  });

  it('ignores spacing around punctuation but not between words', () => {
    expect(checkTyped('x=1;', 'x = 1;', 'javascript')).toEqual({ ok: true, lenient: true });
    expect(checkTyped('letx = 1;', 'let x = 1;', 'javascript')).toMatchObject({ ok: false });
  });

  it('fails on a case error and points at the first wrong character', () => {
    const typed = 'document.getElementByID("list");';
    const result = checkTyped(typed, 'document.getElementById("list");', 'javascript');
    expect(result).toMatchObject({ ok: false, offset: typed.indexOf('ID') + 1 });
    if (!result.ok) expect(result.message).toContain('Capital letters matter');
  });

  it('maps the mistake back to the original position across lines and indentation', () => {
    const typed = 'if (done) {\n    count++;\n    totl = 0;\n}';
    const result = checkTyped(typed, 'if (done) {\n  count++;\n  total = 0;\n}', 'javascript');
    expect(result).toMatchObject({ ok: false, offset: typed.indexOf('totl') + 3 });
  });

  it('reports missing code at the end with what comes next', () => {
    const typed = 'const list = document.getElementById(';
    const result = checkTyped(typed, 'const list = document.getElementById("task-list");', 'javascript');
    expect(result).toMatchObject({ ok: false, offset: typed.length });
    if (!result.ok) expect(result.message).toContain('"task-list");');
  });

  it('reports a missing line', () => {
    const result = checkTyped('a();', 'a();\nb();', 'javascript');
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.message).toContain('new line');
  });

  it('reports extra code', () => {
    const result = checkTyped('<li>One</li>\n<li>Two</li>', '<li>One</li>', 'html');
    expect(result).toMatchObject({ ok: false, offset: '<li>One</li>\n'.length });
    if (!result.ok) expect(result.message).toContain('extra code');
  });

  it('asks for input when nothing was typed', () => {
    expect(checkTyped('   \n  ', 'body {', 'css')).toMatchObject({ ok: false, offset: 0 });
  });
});
