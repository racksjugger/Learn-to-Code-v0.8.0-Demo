// The languages whose programs run straight from their code: where each one's program may be, its
// check and its run. Their checks only parse the code.
import { existsSync, writeFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { powershellPath } from '../install';
import type { ProjectFile } from '../pipeline/steps';
import { UserError, which } from '../proc';
import { findYtDlp } from '../sources/youtube';
import { CannotCheck, exec, filesIn, fromWinget, inFolders, inside, languagesFolder, notIncluded, ownFile, pathsIn, PLAIN, problemsIn, startFile, startsOneFile, textOf, usesOthers, type Job, type Problem, type Toolchain } from './common';

// ---- Python ----

const PYTHON_CHECK = `import sys
for name in sys.argv[1:]:
    try:
        with open(name, encoding="utf-8") as f:
            compile(f.read(), name, "exec", dont_inherit=True)
    except (SyntaxError, ValueError) as e:
        print(f"{name}:{getattr(e, 'lineno', None) or 0}: {getattr(e, 'msg', None) or e}")
`;

export const python: Toolchain = {
  id: 'python',
  languages: ['python'],
  programs: ['python.exe', 'python3.exe'],
  look: (places) => [
    which('python'), // py isn't used: it can point to a Python that's gone
    which('python3'),
    ...inFolders(inside('LOCALAPPDATA', 'Programs', 'Python'), /^Python3/i, 'python.exe'),
    ...inFolders(inside('ProgramFiles'), /^Python3/i, 'python.exe'),
    ...inFolders('C:\\', /^Python3/i, 'python.exe'),
    path.join(path.dirname(findYtDlp(places.ytDlpPath)), 'python.exe'), // Agent Reach's, which building needs anyway
  ],
  version: { args: ['--version'], pattern: /^Python (\d+)\.(\d+)/m, min: [3, 10] },
  sample: { path: 'main.py', code: 'print("Hello")' },
  site: 'python.org',
  async check(job) {
    // -I: nothing is imported from the lesson's folder or the learner's settings.
    const res = await exec(job, ['-I', '-X', 'utf8', '-c', PYTHON_CHECK, ...pathsIn(job, 'python')]);
    if (res.code !== 0) throw new CannotCheck('Python’s check stopped.');
    return problemsIn(res.stdout, PLAIN, job);
  },
  run: (job) => startsOneFile('python', 'python', [], /^if __name__\s*==/m)(job).map((c) => ({ ...c, env: { PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' } })),
};

// ---- TypeScript, JavaScript without a page, and SQL: all three with Deno, which building needs anyway ----

const DENO = {
  programs: ['deno.exe'],
  look: () => [which('deno'), ...fromWinget(/^DenoLand\.Deno/i, 'deno.exe'), inside('LOCALAPPDATA', 'Microsoft', 'WinGet', 'Links', 'deno.exe'), inside('USERPROFILE', '.deno', 'bin', 'deno.exe')],
  version: { args: ['--version'], pattern: /^deno (\d+)\.(\d+)/m, min: [2, 2] as [number, number] }, // the first with SQLite
  download: { step: 'deno' as const, mb: 44, from: 'Deno, from Microsoft’s winget' },
};
const DENO_QUIET = { NO_COLOR: '1', DENO_NO_UPDATE_CHECK: '1' };
const DENO_OFFLINE = ['--no-remote', '--no-npm', '--no-lock'];
const DENO_LENIENT = ['--unstable-sloppy-imports', '--unstable-bare-node-builtins']; // import './names', import 'fs'
const NODE_NAMES = Object.fromEntries(builtinModules.filter((m) => !/^(?:_|node:)/.test(m)).map((m) => [m, `node:${m}`])); // without npm, Deno needs 'fs' spelled out
const NODE_IMPORTS = `--import-map=data:application/json;base64,${Buffer.from(JSON.stringify({ imports: NODE_NAMES })).toString('base64')}`;

const NODE_GLOBALS = /\b(?:process|global|Buffer|__dirname|__filename|NodeJS|require|exports)\b|<reference\s+types/; // the check knows these only once something of Node is imported
// Other ways to name a file: with a comment in the import, with the word or the name written in codes, or in a comment that Deno reads. A // comment
// that ends in “from” and goes on in the next line isn't one.
const HIDDEN_IMPORT = /\b(?:from|(?:import|require)\s*\(?)\s*(?:\/[/*](?<!\/\/[^\n]*\n\s*\/[/*])|<!--|-->|["'`][^"'`\n]*(?:%[0-9a-f]{2}|\\))|\\u(?:00|\{0*)(?:[46][1-9a-f]|[57][0-9a])|@(?:ts-types|deno-types|ts-self-types|jsxImportSource)|sourceMappingURL/i;
const SETTINGS_FILE = /(?:^|\/)(?:deno|package|[jt]sconfig[\w.-]*)\.json$/i; // Deno follows these, also to other folders
const NOT_THERE = /Import "([^"]+)" not a dependency|A remote specifier was requested: "([^"]+)"|import access to "([^":]+)|(npm) specifiers were requested/; // how Deno says that a package isn't here
// Not mistakes: with Node's names, a timer isn't the number that it is in a page, and the lesson's settings files were taken out.
const ONLY_HERE = /^(?:Type|Argument of type) 'Timeout' is not assignable to (?:type|parameter of type) 'number|^Cannot find module '(?:[^']*\/)?(?:deno|package|[jt]sconfig[\w.-]*)\.json'/;

/** True if TypeScript code has decorators of the older kind, as nearly all tutorials do. Only the newer kind gets a “context”. */
function hasOldDecorators(job: Job): boolean {
  const code = filesIn(job, 'typescript').map(textOf);
  return code.some((text) => /^[^\S\n]*@[A-Za-z_]/m.test(text)) && !code.some((text) => /context/i.test(text));
}

export const typescript: Toolchain = {
  id: 'typescript',
  languages: ['typescript'],
  alsoRuns: ['javascript'], // without a page; src/lint.ts checks it
  reads: ['javascript', 'json'],
  ...DENO,
  sample: { path: 'main.ts', code: 'const name: string = "you";\nconsole.log(name);' },
  async check(job) {
    const code = filesIn(job, 'typescript').map(textOf);
    const names = /(?:\b(?:from|(?:import|require)\s*\(?)|<reference\b[^>\n]*?\b(?:path|types)\s*=)\s*["'`]([^"'`\n]+)/g;
    if (filesIn(job, 'typescript', 'javascript').some((f) => HIDDEN_IMPORT.test(textOf(f))) || ['typescript', 'javascript'].some((l) => usesOthers(job, l, names))) throw new CannotCheck('The TypeScript code uses files from outside the lesson.');
    for (const f of job.files.filter((f) => SETTINGS_FILE.test(f.path))) await rm(path.join(job.folder, f.path), { force: true });
    // Tutorials rarely write TypeScript's strictest kind, and use the page's names without saying so. noImplicitOverride is Deno's own idea.
    await writeFile(path.join(job.folder, 'deno.json'), JSON.stringify({ compilerOptions: { lib: ['esnext', 'dom', 'dom.iterable', 'deno.ns'], strict: false, noImplicitOverride: false, ...(hasOldDecorators(job) && { experimentalDecorators: true }) }, imports: NODE_NAMES }));
    const node = code.some((text) => NODE_GLOBALS.test(text)) ? [path.join(job.temp, 'node.ts')] : [];
    for (const name of node) await writeFile(name, 'import "node:process";\n');
    const res = await exec(job, ['check', ...DENO_OFFLINE, ...DENO_LENIENT, '--config', 'deno.json', ...pathsIn(job, 'typescript'), ...node], DENO_QUIET);
    if (res.code === 0) return [];
    const problems: Problem[] = [];
    let message = '';
    let skipped = false;
    for (const line of `${res.stdout}\n${res.stderr}`.split(/\r?\n/)) {
      message = /^(?:TS\d+ \[ERROR\]|error): (?:SyntaxError: )?(.+)/.exec(line)?.[1] ?? message;
      const place = /^\s+at (file:\/\/\S+?):(\d+):\d+$/.exec(line);
      const file = place && ownFile(place[1], job);
      const missing = file ? NOT_THERE.exec(message)?.slice(1).find(Boolean) : undefined;
      if (missing && missing !== 'node') throw missing === 'npm' ? new CannotCheck('The program needs a package from npm.') : notIncluded(missing, 'typescript');
      if (file && ONLY_HERE.test(message)) skipped = true;
      else if (file && message && !missing) problems.push({ file, line: Number(place[2]), message });
      if (place) message = '';
    }
    if (!problems.length && !skipped && !/^TS\d+ \[ERROR\]: Import "node" /m.test(res.stderr)) throw new CannotCheck('TypeScript’s check stopped.');
    return problems;
  },
  run(job) {
    const start = startFile(filesIn(job, 'typescript', 'javascript'), job.last);
    if (!start) return [];
    let config = ['--no-config'];
    if (hasOldDecorators(job)) {
      config = ['--config', path.join(job.temp, 'deno.json')];
      writeFileSync(config[1], '{ "compilerOptions": { "experimentalDecorators": true } }');
    }
    const place = path.join(job.folder, start.path);
    // TypeScript's own compiler gives a program these two names, and Deno only knows them in files without an import.
    const names = `globalThis.__filename=${JSON.stringify(place)};globalThis.__dirname=${JSON.stringify(path.dirname(place))}`;
    const newer = job.version[0] > 2 || job.version[1] >= 9; // tried with 2.9; the oldest ones that work here don't have these options
    // --ignore-env: "process.env.PORT || 3000" gets no value from this PC, instead of an error.
    const extra = newer ? ['--ignore-env', ...(start.language === 'typescript' ? [`--preload=data:text/javascript;base64,${Buffer.from(names).toString('base64')}`] : [])] : [];
    const args = ['run', '--no-prompt', ...config, ...DENO_OFFLINE, ...DENO_LENIENT, '--unstable-detect-cjs', NODE_IMPORTS, '--allow-read=.', '--allow-write=.', ...extra, start.path];
    return [{ program: job.program, args, show: `deno run ${start.path}`, env: { DENO_NO_UPDATE_CHECK: '1' } }];
  },
};

/** Builds the arguments that run a job's SQL in memory (resources/run-sql.js). */
function sqlArgs(job: Job, ...more: string[]): string[] {
  return ['run', '--no-prompt', '--no-config', ...DENO_OFFLINE, '--allow-read=.', path.join(job.resources, 'run-sql.js'), ...more, ...pathsIn(job, 'sql')];
}

export const sql: Toolchain = {
  id: 'sql',
  languages: ['sql'],
  ...DENO,
  sealed: true,
  dialects: true,
  sample: { path: 'main.sql', code: 'CREATE TABLE t (id INT);\nSELECT * FROM t;' },
  async check(job) {
    const res = await exec(job, sqlArgs(job, '--check'), DENO_QUIET);
    const problems = problemsIn(res.stdout, /^(?!skipped )(.+?):(\d+): (.+)$/gm, job);
    if (res.code !== 0 && !problems.length) throw new CannotCheck('SQLite’s check stopped.');
    return problems;
  },
  run: (job) => (pathsIn(job, 'sql').length ? [{ program: job.program, args: sqlArgs(job), show: `sqlite ${pathsIn(job, 'sql').join(' ')}`, env: { DENO_NO_UPDATE_CHECK: '1' } }] : []),
};

// ---- PowerShell and Bash ----

// The parser opens the modules that a script names, and the ones that those name, wherever they are. A line that's
// only a comment can have the words too.
const POWERSHELL_USING = /\busing(?:[\s`]|<#(?:[^#]|#(?!>))*#>)+(?:module\b(?<!^[^\S\n]*#[^\n>]*)|assembly\b(?![ \t]+["']?[a-z][\w.]*["']?[ \t]*(?:[\r\n;#]|$)))|\bImport-DscResource\b/im;

/** Builds the script that has PowerShell parse files without running them. Their names are simple, so they need no escaping. */
function powershellCheck(files: string[]): string {
  return `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
[Threading.Thread]::CurrentThread.CurrentUICulture = 'en-US'
foreach ($name in @(${files.map((f) => `'${f}'`).join(', ')})) {
  $tokens = $null; $errors = $null
  $text = [IO.File]::ReadAllText((Join-Path (Get-Location).ProviderPath $name))
  [void][Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$errors)
  foreach ($e in $errors) { "\${name}:$($e.Extent.StartLineNumber): $($e.Message)" }
}`;
}

export const powershell: Toolchain = {
  id: 'powershell',
  languages: ['powershell'],
  programs: ['pwsh.exe', 'powershell.exe'],
  look: () => [which('pwsh'), inside('ProgramFiles', 'PowerShell', '7', 'pwsh.exe'), powershellPath()],
  version: { args: ['-NoProfile', '-NonInteractive', '-Command', '"PowerShell $($PSVersionTable.PSVersion)"'], pattern: /^PowerShell (\d+)\.(\d+)/m, min: [5, 1] },
  sample: { path: 'main.ps1', code: 'Write-Host "Hello"' },
  async check(job) {
    if (filesIn(job, 'powershell').some((f) => POWERSHELL_USING.test(textOf(f)))) throw new CannotCheck('The PowerShell code takes in modules, which the check doesn’t open.');
    const script = Buffer.from(powershellCheck(pathsIn(job, 'powershell')), 'utf16le').toString('base64');
    const res = await exec(job, ['-NoProfile', '-NonInteractive', '-EncodedCommand', script]);
    if (res.code !== 0) throw new CannotCheck('PowerShell’s check stopped.');
    return problemsIn(res.stdout, PLAIN, job);
  },
  run(job) {
    const start = startFile(job.files.filter((f) => /\.ps1$/i.test(f.path)), job.last);
    if (!start) return [];
    // Windows PowerShell doesn't start in a folder with [ or ] in its name, such as "Python [2026]", unless it's told to go there.
    const file = /[[\]]/.test(job.folder) ? ['-Command', `Set-Location -LiteralPath ([Environment]::CurrentDirectory); & './${start.path}'; exit $LASTEXITCODE`] : ['-File', start.path];
    return [{ program: job.program, args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...file], show: `.\\${start.path.replace(/\//g, '\\')}` }];
  },
};

export const bash: Toolchain = {
  id: 'bash',
  languages: ['bash'],
  programs: ['bash.exe'],
  // Git for Windows has Bash. The bash.exe in Windows' own folders is another system (WSL), with its own files.
  look: () => {
    const git = which('git');
    return [
      ...(git ? ['..', '..\\..'].map((up) => path.join(path.dirname(git), up, 'bin', 'bash.exe')) : []),
      inside('ProgramFiles', 'Git', 'bin', 'bash.exe'),
      inside('ProgramFiles(x86)', 'Git', 'bin', 'bash.exe'),
      inside('LOCALAPPDATA', 'Programs', 'Git', 'bin', 'bash.exe'),
      inside('USERPROFILE', 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe'),
      languagesFolder('git', 'bin', 'bash.exe'),
    ];
  },
  version: { args: ['--version'], pattern: /^GNU bash, version (\d+)\.(\d+)/m, min: [4, 0] },
  sample: { path: 'main.sh', code: 'echo "Hello"' },
  download: { step: 'bash', mb: 70, disk: 440, from: 'Git for Windows, from GitHub' },
  async check(job) {
    const problems: Problem[] = [];
    for (const file of pathsIn(job, 'bash')) {
      const extglob = /\bshopt\s+-\w*s\w*\s[^\n;]*\bextglob\b/.test(textOf(job.files.find((f) => f.path === file)!)) ? ['-O', 'extglob'] : []; // -n doesn't run the line that turns it on
      const res = await exec(job, [...extglob, '-n', file]); // -n: reads the commands without running them
      const found = problemsIn(res.stderr, /^(.+?): line (\d+): (?!`)(.+)$/gm, job); // after `, it only repeats the line
      if (res.code !== 0 && !found.length) throw new CannotCheck('Bash’s check stopped.');
      problems.push(...found);
    }
    return problems;
  },
  run: (job) => startsOneFile('bash', 'bash')(job).map((c) => ({ ...c, env: { USER: process.env.USERNAME ?? '' } })), // "Hello $USER": only Linux and macOS set it
};

// ---- PHP and Ruby ----

const PHP_PARTS = ['curl', 'exif', 'fileinfo', 'gd', 'intl', 'mbstring', 'mysqli', 'openssl', 'pdo_mysql', 'pdo_sqlite', 'sodium', 'sqlite3', 'zip'];

/** Turns on PHP's usual extensions, such as the one with mb_strlen(). PHP for Windows comes with them off, and without settings (php.ini) they stay off. */
export function phpParts(program: string): string[] {
  const folder = path.dirname(program);
  if (process.env.PHPRC || existsSync(path.join(folder, 'php.ini'))) return [];
  const there = PHP_PARTS.filter((name) => existsSync(path.join(folder, 'ext', `php_${name}.dll`)));
  return there.length ? ['extension_dir=ext', ...there.map((name) => `extension=${name}`)].flatMap((setting) => ['-d', setting]) : [];
}

export const php: Toolchain = {
  id: 'php',
  languages: ['php'],
  programs: ['php.exe'],
  look: () => [
    which('php'),
    ...['C:\\php', 'C:\\xampp\\php'].map((folder) => path.join(folder, 'php.exe')),
    ...['C:\\laragon\\bin\\php', 'C:\\wamp64\\bin\\php'].flatMap((folder) => inFolders(folder, /^php/i, 'php.exe')),
    ...inFolders(inside('USERPROFILE', '.config', 'herd', 'bin'), /^php\d/i, 'php.exe'),
    ...fromWinget(/^PHP\.PHP/i, 'php.exe'),
    languagesFolder('php', 'php.exe'),
  ],
  version: { args: ['-n', '--version'], pattern: /^PHP (\d+)\.(\d+)/m, min: [8, 0] },
  sample: { path: 'main.php', code: '<?php\necho "Hello";' },
  download: { step: 'php', mb: 36, disk: 103, from: 'php.net' },
  async check(job) {
    const problems: Problem[] = [];
    for (const file of pathsIn(job, 'php')) {
      // -l: only reads the code. -n: without the learner's php.ini, which can name code to run first.
      const res = await exec(job, ['-n', '-d', 'display_errors=1', '-d', 'log_errors=0', '-d', 'html_errors=0', '-l', file]);
      const found = problemsIn(res.stdout.replace(/^(?:Parse|Fatal) error: +(.+) in (.+?) on line (\d+)$/gm, '$2:$3: $1'), PLAIN, job);
      if (res.code !== 0 && !found.length) throw new CannotCheck('PHP’s check stopped.');
      problems.push(...found);
    }
    return problems;
  },
  run: (job) => startsOneFile('php', 'php', phpParts(job.program))(job),
};

const RUBY_CHECK = `require "prism"
ARGV.each { |name| Prism.parse_file(name).errors.sort_by { |e| e.location.start_offset }.each { |e| puts "#{name}:#{e.location.start_line}: #{e.message}" } }`;

export const ruby: Toolchain = {
  id: 'ruby',
  languages: ['ruby'],
  programs: ['ruby.exe'],
  look: () => [which('ruby'), ...inFolders('C:\\', /^Ruby\d/i, 'bin', 'ruby.exe'), ...inFolders(inside('LOCALAPPDATA', 'Programs'), /^Ruby\d/i, 'bin', 'ruby.exe'), languagesFolder('ruby', 'bin', 'ruby.exe')],
  version: { args: ['--version'], pattern: /^ruby (\d+)\.(\d+)/m, min: [3, 3] }, // the first with its new parser, Prism
  sample: { path: 'main.rb', code: 'puts "Hello"' },
  download: { step: 'ruby', mb: 20, disk: 65, from: 'RubyInstaller, from GitHub' },
  async check(job) {
    const res = await exec(job, ['--disable=gems,rubyopt', '-W0', '-Eutf-8', '-e', RUBY_CHECK, ...pathsIn(job, 'ruby')], { RUBYLIB: '' });
    if (res.code !== 0) throw new CannotCheck('Ruby’s check stopped.');
    return problemsIn(res.stdout, PLAIN, job);
  },
  run: startsOneFile('ruby', 'ruby', [], /^if __FILE__\s*==/m),
};

// ---- Lua, R and Julia ----

const ROBLOX = /\b(?:game\s*:\s*GetService|Instance\.new|script\.Parent|workspace\s*[.:])/;

/** True if Lua code is for Roblox, which has its own kind of Lua. */
function isRoblox(job: Job): boolean {
  return filesIn(job, 'lua').some((f) => /\.luau$/i.test(f.path) || ROBLOX.test(textOf(f)));
}

export const lua: Toolchain = {
  id: 'lua',
  languages: ['lua'],
  programs: ['lua.exe', 'lua54.exe', 'lua55.exe', 'lua53.exe'],
  look: () => [which('lua'), which('lua55'), which('lua54'), ...inFolders(inside('ProgramFiles'), /^Lua$/i, 'lua.exe'), ...inFolders(inside('LOCALAPPDATA', 'Programs'), /^Lua$/i, 'bin', 'lua.exe'), languagesFolder('lua', 'lua54.exe')],
  version: { args: ['-v'], pattern: /^Lua (\d+)\.(\d+)/m, min: [5, 3] },
  sample: { path: 'main.lua', code: 'print("Hello")' },
  download: { step: 'lua', mb: 0.4, from: 'LuaBinaries, from SourceForge' },
  async check(job) {
    if (isRoblox(job)) throw new CannotCheck('The code is for Roblox, which has its own kind of Lua.');
    // The files are named in the code, because Lua would run one that's an argument. -E: without the learner's own start code.
    const names = pathsIn(job, 'lua').map((p) => JSON.stringify(p)).join(', ');
    const res = await exec(job, ['-E', '-e', `for _, name in ipairs({${names}}) do local _, why = loadfile(name, "t"); if why then print(why) end end`]);
    if (res.code !== 0) throw new CannotCheck('Lua’s check stopped.');
    return problemsIn(res.stdout, PLAIN, job);
  },
  run(job) {
    if (isRoblox(job)) throw new UserError('This program is for Roblox, so it only runs in Roblox Studio.');
    return startsOneFile('lua', 'lua')(job);
  },
};

export const r: Toolchain = {
  id: 'r',
  languages: ['r'],
  programs: ['Rscript.exe'],
  look: () => [
    which('Rscript'),
    ...[inside('ProgramFiles', 'R'), inside('LOCALAPPDATA', 'Programs', 'R')].flatMap((folder) => inFolders(folder, /^R-\d/i, 'bin', 'Rscript.exe')),
    languagesFolder('r', 'bin', 'Rscript.exe'),
  ],
  version: { args: ['--version'], pattern: /\bversion (\d+)\.(\d+)/, min: [4, 2] }, // the first that reads UTF-8 on Windows
  sample: { path: 'main.R', code: 'print("Hello")' },
  download: { step: 'r', mb: 91, disk: 200, from: 'r-project.org' },
  async check(job) {
    const res = await exec(job, ['--vanilla', path.join(job.resources, 'run-r.R'), '--check', ...pathsIn(job, 'r')], { LC_ALL: '', LANGUAGE: 'en' });
    if (res.code !== 0) throw new CannotCheck('R’s check stopped.');
    return problemsIn(res.stdout, PLAIN, job);
  },
  run: (job) => startsOneFile('r', 'Rscript', ['--vanilla', path.join(job.resources, 'run-r.R')])(job),
};

const JULIA_CHECK = `for name in ARGS
    try
        Base.JuliaSyntax.parseall(Expr, read(name, String); filename = name)
    catch e
        e isa Base.JuliaSyntax.ParseError || rethrow()
        for d in e.diagnostics
            d.level === :error && println(name, ":", Base.JuliaSyntax.source_location(e.source, d.first_byte)[1], ": ", d.message)
        end
    end
end`;

export const julia: Toolchain = {
  id: 'julia',
  languages: ['julia'],
  programs: ['julia.exe'],
  look: () => [
    which('julia'),
    ...[inside('LOCALAPPDATA', 'Programs'), inside('LOCALAPPDATA', 'Programs', 'Julia'), 'C:\\'].flatMap((folder) => inFolders(folder, /^Julia-\d/i, 'bin', 'julia.exe')),
    languagesFolder('julia', 'bin', 'julia.exe'),
  ],
  version: { args: ['--startup-file=no', '--version'], pattern: /^julia version (\d+)\.(\d+)/m, min: [1, 10] }, // the first with its new parser
  sample: { path: 'main.jl', code: 'println("Hello")' },
  download: { step: 'julia', mb: 295, disk: 1150, from: 'julialang.org' },
  async check(job) {
    const res = await exec(job, ['--startup-file=no', '-e', JULIA_CHECK, ...pathsIn(job, 'julia')]);
    if (res.code !== 0) throw new CannotCheck('Julia’s check stopped.');
    return problemsIn(res.stdout, PLAIN, job);
  },
  run: startsOneFile('julia', 'julia', ['--startup-file=no']),
};
