// How the editor colors and indents each language, by its id in the table. Any other language is
// plain text. Nothing here types for the learner: tags, brackets and list items aren't filled in.
import { cpp } from '@codemirror/lang-cpp';
import { css } from '@codemirror/lang-css';
import { go } from '@codemirror/lang-go';
import { html } from '@codemirror/lang-html';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { less } from '@codemirror/lang-less';
import { markdown } from '@codemirror/lang-markdown';
import { php } from '@codemirror/lang-php';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { sass } from '@codemirror/lang-sass';
import { sql } from '@codemirror/lang-sql';
import { wast } from '@codemirror/lang-wast';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { LanguageSupport, StreamLanguage, type StreamParser } from '@codemirror/language';
import { csharp, dart, kotlin, objectiveC, scala } from '@codemirror/legacy-modes/mode/clike';
import { clojure } from '@codemirror/legacy-modes/mode/clojure';
import { cobol } from '@codemirror/legacy-modes/mode/cobol';
import { commonLisp } from '@codemirror/legacy-modes/mode/commonlisp';
import { crystal } from '@codemirror/legacy-modes/mode/crystal';
import { erlang } from '@codemirror/legacy-modes/mode/erlang';
import { fortran } from '@codemirror/legacy-modes/mode/fortran';
import { groovy } from '@codemirror/legacy-modes/mode/groovy';
import { haskell } from '@codemirror/legacy-modes/mode/haskell';
import { julia } from '@codemirror/legacy-modes/mode/julia';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { fSharp, oCaml } from '@codemirror/legacy-modes/mode/mllike';
import { octave } from '@codemirror/legacy-modes/mode/octave';
import { pascal } from '@codemirror/legacy-modes/mode/pascal';
import { perl } from '@codemirror/legacy-modes/mode/perl';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { r } from '@codemirror/legacy-modes/mode/r';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { scheme } from '@codemirror/legacy-modes/mode/scheme';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { simpleMode } from '@codemirror/legacy-modes/mode/simple-mode';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { vb } from '@codemirror/legacy-modes/mode/vb';
import { verilog } from '@codemirror/legacy-modes/mode/verilog';
import { vhdl } from '@codemirror/legacy-modes/mode/vhdl';
import type { Language } from '../../../shared/lesson';

/** Wraps one of CodeMirror's older modes. */
function mode<State>(parser: StreamParser<State>): () => LanguageSupport {
  return () => new LanguageSupport(StreamLanguage.define(parser));
}

/** Colors comments, strings, numbers and keywords, for a language that CodeMirror has no package for. */
function simple(comment: RegExp, keywords: string): () => LanguageSupport {
  return mode(
    simpleMode({
      start: [
        { regex: comment, token: 'comment' },
        { regex: /"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?/, token: 'string' },
        { regex: /\d[\w.]*/, token: 'number' },
        { regex: new RegExp(`(?:${keywords.split(' ').join('|')})\\b`), token: 'keyword' },
        { regex: /[\w$@]+/, token: 'variable' },
      ],
    }),
  );
}

const SUPPORT: Record<string, () => LanguageSupport> = {
  html: () => html({ autoCloseTags: false }),
  css,
  javascript: () => javascript(),
  typescript: () => javascript({ typescript: true }),
  python,
  java,
  processing: java,
  c: cpp,
  cpp,
  arduino: cpp,
  go: () => go(),
  rust,
  php: () => php({ baseLanguage: html({ matchClosingTags: false, autoCloseTags: false }).language }),
  sql: () => sql(),
  sass: () => sass(),
  less,
  json,
  yaml: () => yaml(),
  xml: () => xml({ autoCloseTags: false }),
  markdown: () => markdown({ addKeymap: false }),
  webassembly: wast,
  csharp: mode(csharp),
  kotlin: mode(kotlin),
  dart: mode(dart),
  scala: mode(scala),
  objectivec: mode(objectiveC),
  ruby: mode(ruby),
  swift: mode(swift),
  lua: mode(lua),
  r: mode(r),
  bash: mode(shell),
  powershell: mode(powerShell),
  perl: mode(perl),
  haskell: mode(haskell),
  julia: mode(julia),
  matlab: mode(octave),
  visualbasic: mode(vb),
  pascal: mode(pascal),
  fortran: mode(fortran),
  cobol: mode(cobol),
  fsharp: mode(fSharp),
  ocaml: mode(oCaml),
  erlang: mode(erlang),
  clojure: mode(clojure),
  commonlisp: mode(commonLisp),
  scheme: mode(scheme),
  groovy: mode(groovy),
  crystal: mode(crystal),
  verilog: mode(verilog),
  vhdl: mode(vhdl),
  toml: mode(toml),
  elixir: simple(/#.*/, 'def defp defmodule defmacro defstruct do end if else unless case cond when fn for with in and or not true false nil import alias use require raise try rescue after receive'),
  nim: simple(/#.*/, 'proc func method iterator template macro var let const type object ref enum of case if elif else when while for in return result import from export echo and or not true false nil discard block break continue try except raise'),
  gdscript: simple(/#.*/, 'extends class_name func var const signal enum static if elif else match while for in return pass break continue and or not true false null self super await @export @onready void int float bool String'),
  zig: simple(/\/\/.*/, 'const var fn pub return if else while for switch break continue defer errdefer try catch orelse struct enum union error test comptime inline and or true false null undefined void bool u8 i32 u32 usize f32 f64 anyerror'),
  solidity: simple(/\/\/.*/, 'pragma solidity contract interface library struct enum mapping event modifier constructor function returns return public private internal external view pure payable memory storage calldata if else for while do break continue require revert emit new delete import is uint uint256 int address bool string bytes32 true false'),
  graphql: simple(/#.*/, 'type query mutation subscription schema input enum interface union scalar fragment on extend directive implements true false null'),
  prolog: simple(/%.*/, 'is not fail true false halt write nl assert retract findall member append consult dynamic'),
  assembly: simple(/[;#].*/, 'section segment global extern equ times db dw dd dq resb resw resd resq byte word dword qword ptr mov movzx movsx add sub mul imul div idiv inc dec neg and or xor not shl shr push pop call ret jmp je jne jz jnz jg jge jl jle ja jb cmp test lea int syscall nop loop'),
};

const made = new Map<string, LanguageSupport>();

/**
 * Returns CodeMirror's support for a language, or undefined for plain text. `snippet`: a piece of a file rather than all
 * of it, which matters in PHP, where code outside <?php is HTML.
 */
export function languageSupport(language: Language, snippet = false): LanguageSupport | undefined {
  const plainPhp = language === 'php' && snippet;
  const key = plainPhp ? 'php snippet' : language;
  const known = made.get(key) ?? (plainPhp ? php({ plain: true }) : Object.hasOwn(SUPPORT, language) ? SUPPORT[language]() : undefined);
  if (known) made.set(key, known);
  return known;
}
