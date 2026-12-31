import { classHighlighter, highlightCode } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';
import { LANGUAGE_TABLE } from '../shared/languages';
import { languageSupport } from '../webview/src/editor/languages';

/** Colors some code, and returns its text and the parts that got a color, as "class:text". */
function color(code: string, language: string, snippet = false): { text: string; parts: string[] } {
  let text = '';
  const parts: string[] = [];
  const put = (piece: string, classes: string) => {
    text += piece;
    if (classes) parts.push(`${classes.replace(/tok-/g, '')}:${piece}`);
  };
  highlightCode(code, languageSupport(language, snippet)!.language.parser.parse(code), classHighlighter, put, () => put('\n', ''));
  return { text, parts };
}

describe('colors', () => {
  it('has colors for every language in the table except plain text, and never changes the code', () => {
    const code = '# a "note" // or -- this\nif (x == 1) { print("é\\n"); }\n\tend; <b>\'a\'</b>\n';
    for (const { id } of LANGUAGE_TABLE.filter((l) => l.id !== 'text')) expect([id, color(code, id).text]).toEqual([id, code]);
    expect(languageSupport('text')).toBeUndefined();
    expect(languageSupport('Gleam')).toBeUndefined();
    expect(languageSupport('toString')).toBeUndefined();
  });

  it('colors keywords, strings and comments', () => {
    const samples: [string, string, string][] = [
      ['python', 'def add(a, b):', 'keyword:def'],
      ['c', 'return "a";', 'string:"a"'],
      ['csharp', 'using System;', 'keyword:using'],
      ['sql', 'SELECT name FROM users;', 'keyword:SELECT'],
      ['powershell', '# hello', 'comment:# hello'],
      ['haskell', 'module Main where', 'keyword:module'],
      ['elixir', 'defmodule Math do', 'keyword:defmodule'],
      ['nim', 'proc add(a: int): int =', 'keyword:proc'],
      ['gdscript', 'func _ready():', 'keyword:func'],
      ['zig', 'pub fn main() void {', 'keyword:pub'],
      ['solidity', 'contract Coin { } // coin', 'comment:// coin'],
      ['graphql', 'type User { id: ID }', 'keyword:type'],
      ['prolog', 'likes(mary, "food"). % yes', 'string:"food"'],
      ['assembly', 'mov eax, 5 ; five', 'keyword:mov'],
    ];
    for (const [language, code, part] of samples) expect([language, color(code, language).parts]).toEqual([language, expect.arrayContaining([part])]);
  });

  it('colors PHP both with and without its opening tag', () => {
    expect(color('<?php\necho "Hi";', 'php').parts).toContain('keyword:echo');
    expect(color('echo "Hi";', 'php', true).parts).toContain('keyword:echo');
  });
});
