// The table of languages: their names, file endings and typing rules. A language's logo is
// webview/src/logos/<id>.svg. A lesson can be in any other language too: it then shows only the name it was given.

export type LanguageInfo = {
  id: string; // what lessons call it: "python"
  name: string; // what people read: "Python"
  aliases?: string[]; // its other names, in small letters
  files: string[]; // its file endings, the usual one first
  indent: number | 'tab'; // one level of indentation, for code that doesn't show it by itself
  // What counts in typed code. Names and capital letters do, unless a rule here says otherwise.
  indentCounts?: true; // the spaces in front of a line decide what it belongs to
  spacesCount?: true; // a space more or less can mean something else, as in Bash
  sameQuotes?: true; // ' and " are the same thing
  optionalSemicolon?: true; // a ; at the end of a line can be left out
  anyCase?: true; // capital letters don't count
  runs?: true; // its code can be checked and run (src/code/toolchains.ts)
};

const LIST: LanguageInfo[] = [
  // Web pages: checked while building and shown in the preview.
  { id: 'html', name: 'HTML', files: ['html', 'htm'], indent: 2, sameQuotes: true },
  { id: 'css', name: 'CSS', aliases: ['cascading style sheets'], files: ['css'], indent: 2, sameQuotes: true },
  { id: 'javascript', name: 'JavaScript', aliases: ['js', 'ecmascript', 'es6', 'vanilla js', 'vanilla javascript', 'node', 'node.js', 'nodejs'], files: ['js', 'mjs'], indent: 2, sameQuotes: true, optionalSemicolon: true, runs: true },

  // Languages with a code check and Run.
  { id: 'python', name: 'Python', aliases: ['py'], files: ['py'], indent: 4, indentCounts: true, sameQuotes: true, optionalSemicolon: true, runs: true },
  { id: 'typescript', name: 'TypeScript', aliases: ['ts'], files: ['ts', 'mts'], indent: 2, sameQuotes: true, optionalSemicolon: true, runs: true },
  { id: 'sql', name: 'SQL', aliases: ['mysql', 'sqlite', 'postgresql', 'postgres', 'mariadb', 'sql server', 'microsoft sql server', 'ms sql server', 'mssql', 'ms sql', 't-sql', 'tsql', 'transact-sql', 'pl/sql', 'plsql', 'oracle sql'], files: ['sql'], indent: 4, anyCase: true, runs: true },
  { id: 'powershell', name: 'PowerShell', aliases: ['pwsh', 'windows powershell', 'powershell core'], files: ['ps1', 'psm1'], indent: 4, spacesCount: true, optionalSemicolon: true, anyCase: true, runs: true },
  { id: 'bash', name: 'Bash', aliases: ['shell', 'sh', 'zsh', 'shell script', 'shell scripting', 'bash script', 'bash scripting', 'unix shell', 'linux shell'], files: ['sh', 'bash'], indent: 2, spacesCount: true, optionalSemicolon: true, runs: true },
  { id: 'c', name: 'C', files: ['c', 'h'], indent: 4, runs: true },
  { id: 'cpp', name: 'C++', aliases: ['c++', 'cplusplus', 'c plus plus', 'c/c++', 'c++/c', 'c / c++', 'c and c++'], files: ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'h'], indent: 4, runs: true },
  { id: 'java', name: 'Java', files: ['java'], indent: 4, runs: true },
  { id: 'csharp', name: 'C#', aliases: ['c sharp', 'c-sharp', 'cs'], files: ['cs'], indent: 4, runs: true },
  { id: 'go', name: 'Go', aliases: ['golang'], files: ['go'], indent: 'tab', optionalSemicolon: true, runs: true },
  { id: 'php', name: 'PHP', files: ['php'], indent: 4, runs: true },
  { id: 'ruby', name: 'Ruby', files: ['rb'], indent: 2, optionalSemicolon: true, runs: true },
  { id: 'lua', name: 'Lua', aliases: ['luau', 'roblox lua', 'roblox luau'], files: ['lua', 'luau'], indent: 2, sameQuotes: true, optionalSemicolon: true, runs: true },
  { id: 'rust', name: 'Rust', files: ['rs'], indent: 4, runs: true },
  { id: 'kotlin', name: 'Kotlin', files: ['kt', 'kts'], indent: 4, optionalSemicolon: true, runs: true },
  { id: 'r', name: 'R', files: ['r'], indent: 2, sameQuotes: true, optionalSemicolon: true, runs: true },
  { id: 'julia', name: 'Julia', files: ['jl'], indent: 4, optionalSemicolon: true, runs: true },
  { id: 'dart', name: 'Dart', files: ['dart'], indent: 2, sameQuotes: true, runs: true },

  // Languages with a lesson and colors only.
  { id: 'swift', name: 'Swift', files: ['swift'], indent: 4, optionalSemicolon: true },
  { id: 'objectivec', name: 'Objective-C', aliases: ['objective c', 'objc', 'obj-c'], files: ['m', 'mm', 'h'], indent: 4 },
  { id: 'scala', name: 'Scala', files: ['scala', 'sc'], indent: 2, optionalSemicolon: true },
  { id: 'groovy', name: 'Groovy', files: ['groovy'], indent: 4, optionalSemicolon: true },
  { id: 'perl', name: 'Perl', files: ['pl', 'pm'], indent: 4 },
  { id: 'matlab', name: 'MATLAB', aliases: ['octave', 'gnu octave'], files: ['m'], indent: 4 },
  { id: 'visualbasic', name: 'Visual Basic', aliases: ['vb', 'vb.net', 'visual basic .net', 'vba', 'visual basic for applications'], files: ['vb', 'bas'], indent: 4, anyCase: true },
  { id: 'fsharp', name: 'F#', aliases: ['f sharp'], files: ['fs', 'fsx'], indent: 4, indentCounts: true },
  { id: 'haskell', name: 'Haskell', files: ['hs'], indent: 4, indentCounts: true },
  { id: 'ocaml', name: 'OCaml', files: ['ml', 'mli'], indent: 2 },
  { id: 'elixir', name: 'Elixir', files: ['ex', 'exs'], indent: 2 },
  { id: 'erlang', name: 'Erlang', files: ['erl', 'hrl'], indent: 4 },
  { id: 'clojure', name: 'Clojure', aliases: ['clojurescript'], files: ['clj', 'cljs', 'cljc'], indent: 2, spacesCount: true },
  { id: 'commonlisp', name: 'Common Lisp', aliases: ['lisp'], files: ['lisp', 'lsp', 'cl'], indent: 2, spacesCount: true },
  { id: 'scheme', name: 'Scheme', files: ['scm', 'ss'], indent: 2, spacesCount: true },
  { id: 'prolog', name: 'Prolog', files: ['pl', 'pro'], indent: 4 },
  { id: 'nim', name: 'Nim', files: ['nim'], indent: 2, indentCounts: true, optionalSemicolon: true },
  { id: 'crystal', name: 'Crystal', files: ['cr'], indent: 2, optionalSemicolon: true },
  { id: 'zig', name: 'Zig', files: ['zig'], indent: 4 },
  { id: 'solidity', name: 'Solidity', files: ['sol'], indent: 4, sameQuotes: true },
  { id: 'gdscript', name: 'GDScript', aliases: ['godot script'], files: ['gd'], indent: 'tab', indentCounts: true, sameQuotes: true, optionalSemicolon: true },
  { id: 'arduino', name: 'Arduino', aliases: ['arduino c', 'arduino c++'], files: ['ino'], indent: 2 },
  { id: 'processing', name: 'Processing', files: ['pde'], indent: 2 },
  { id: 'pascal', name: 'Pascal', aliases: ['delphi', 'object pascal', 'free pascal', 'turbo pascal'], files: ['pas', 'pp', 'dpr'], indent: 2, anyCase: true },
  { id: 'fortran', name: 'Fortran', files: ['f90', 'f95', 'f03', 'f08', 'f', 'for'], indent: 2, sameQuotes: true, anyCase: true },
  { id: 'cobol', name: 'COBOL', files: ['cob', 'cbl'], indent: 4, spacesCount: true, sameQuotes: true, anyCase: true },
  { id: 'assembly', name: 'Assembly', aliases: ['asm', 'assembler', 'nasm', 'masm', 'x86', 'x86 assembly', 'x86-64 assembly', 'x64 assembly', 'arm assembly', 'mips assembly', 'mips'], files: ['asm', 's'], indent: 4, sameQuotes: true },
  { id: 'verilog', name: 'Verilog', aliases: ['systemverilog'], files: ['v', 'sv', 'vh'], indent: 2 },
  { id: 'vhdl', name: 'VHDL', files: ['vhd', 'vhdl'], indent: 2, anyCase: true },
  { id: 'webassembly', name: 'WebAssembly', aliases: ['wasm', 'wat', 'webassembly text'], files: ['wat', 'wast'], indent: 2 },
  { id: 'sass', name: 'Sass', aliases: ['scss'], files: ['scss', 'sass'], indent: 2, sameQuotes: true },
  { id: 'less', name: 'Less', aliases: ['less css'], files: ['less'], indent: 2, sameQuotes: true },
  { id: 'graphql', name: 'GraphQL', files: ['graphql', 'gql'], indent: 2 },
  { id: 'xml', name: 'XML', files: ['xml'], indent: 2, sameQuotes: true },
  { id: 'json', name: 'JSON', files: ['json'], indent: 2 },
  { id: 'yaml', name: 'YAML', aliases: ['yml'], files: ['yaml', 'yml'], indent: 2, indentCounts: true, spacesCount: true, sameQuotes: true },
  { id: 'toml', name: 'TOML', files: ['toml'], indent: 2, sameQuotes: true },
  { id: 'markdown', name: 'Markdown', aliases: ['md'], files: ['md', 'markdown'], indent: 2, spacesCount: true },
  { id: 'text', name: 'Plain text', aliases: ['plaintext', 'txt', 'csv'], files: ['txt', 'csv'], indent: 4, spacesCount: true },
];

/** Every language in the table. */
export const LANGUAGE_TABLE: readonly LanguageInfo[] = LIST;

const BY_NAME = new Map(LIST.flatMap((l) => [l.id, l.name.toLowerCase(), ...(l.aliases ?? [])].map((name) => [name, l] as const)));

/**
 * Finds a language in the table by any of its names, also with a version ("Python 3.12+", "html5"), "programming" or
 * something in brackets after it ("SQL (MySQL)"), and the first one of two ("Bash/Shell").
 */
export function languageInfo(name: string): LanguageInfo | undefined {
  const plain = name.trim().toLowerCase().replace(/\s+/g, ' ');
  const short = plain.replace(/ ?\([^()]*\)$/, '');
  const bare = short.replace(/( (programming|language|lang|scripting|script|code|file))+$/, '');
  const known = BY_NAME.get(plain) ?? BY_NAME.get(bare) ?? BY_NAME.get(bare.replace(/(?: es|[\s-]*v?)\d[\d.]*x?\+?$/, ''));
  return known ?? (short.includes('/') ? languageInfo(short.slice(0, short.indexOf('/'))) : undefined);
}

/** Returns what lessons call a language: its id, or for one that isn't in the table, the name it was given. */
export function languageId(name: string): string {
  const tidy = name.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 40).trim();
  return languageInfo(name)?.id ?? tidy;
}

/** Returns a language's name for people to read. */
export function languageName(language: string): string {
  return languageInfo(language)?.name ?? language;
}

/** Joins names as "A", "A and B" or "A, B and C". */
export function joined(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
}

/** Names several languages for people to read: "C and C++". */
export function languageNames(languages: string[]): string {
  return joined(languages.map(languageName));
}

/** The endings a lesson's files can have: those in the table. No Windows programs (.exe, .bat, .vbs…) are among them. */
export const FILE_ENDINGS = [...new Set(LIST.flatMap((l) => l.files))];

/** Returns one level of indentation the way some code has it (a tab or spaces), or its language's usual one when the code doesn't show it. */
export function indentUnitOf(code: string, language: string): string {
  const starts = code.split('\n').filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0]);
  if (starts.some((s) => s.startsWith('\t'))) return '\t';
  const deeper = starts.map((s, i) => (i ? s.length - starts[i - 1].length : 0)).filter((n) => n > 1);
  const usual = languageInfo(language)?.indent ?? 4;
  if (deeper.length) return ' '.repeat(Math.min(...deeper));
  return usual === 'tab' ? '\t' : ' '.repeat(usual);
}

// These are rarely what a lesson is about when it has other languages: a JavaScript project also has HTML and CSS.
const COME_LATER = ['graphql', 'sql', 'sass', 'less', 'css', 'html', 'xml', 'json', 'yaml', 'toml', 'markdown', 'text'];

/** Lists a lesson's languages, its main one first. */
export function lessonLanguages(lesson: { projects: { languages: string[] }[] }): string[] {
  const all = [...new Set(lesson.projects.flatMap((p) => p.languages))];
  return all.sort((a, b) => COME_LATER.indexOf(a) - COME_LATER.indexOf(b));
}

/** Returns the language of the program that a lesson's Run button starts. A project with a web page has none: it has the preview. */
export function runLanguage(project: { files: { path: string; language: string }[] }): string | undefined {
  if (project.files.some((f) => /\.html?$/i.test(f.path))) return undefined;
  return lessonLanguages({ projects: [{ languages: project.files.map((f) => f.language) }] }).find((l) => languageInfo(l)?.runs);
}

/** Returns a project's main language: what a question is about when it doesn't say. */
export function mainLanguage(project: { languages: string[] }): string {
  return lessonLanguages({ projects: [project] })[0] ?? '';
}
