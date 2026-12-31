// The languages that are compiled first: where each one's compiler may be, its check and its run.
// None of these compilers runs the lesson's code. The tools around them can (cargo, dotnet build), so those aren't used.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ProjectFile } from '../pipeline/steps';
import { which, type ProcResult } from '../proc';
import { CannotCheck, exec, filesIn, fromWinget, inFolders, inside, languagesFolder, notIncluded, pathsIn, problemsIn, startFile, textOf, usesOthers, type Found, type Job, type Problem, type Toolchain } from './common';

const COMPILER = /^(.+?):(\d+):(?:\d+:)? (?:fatal )?error(?:\[\w+\])?: (.+)$/gim; // main.c:5:10: error: expected ';'
const NO_MAIN = /static 'Main' method|function main is undeclared|No 'main' method/; // C#, Go and Dart

/**
 * Returns the mistakes in a compiler's messages. Throws CannotCheck when none is about the lesson's files, or when one is
 * about a library that isn't here: `library` finds its name in the message or in its line of code.
 */
function mistakesIn(res: ProcResult, job: Job, language: string, library: (message: string, line: string) => string | undefined, pattern = COMPILER): Problem[] {
  if (res.code === 0) return [];
  const said = `${res.stdout}\n${res.stderr}`;
  const found = problemsIn(said, pattern, job);
  if (!found.length) throw new CannotCheck(NO_MAIN.test(said) ? 'The program has no main function to start with.' : 'The compiler stopped.');
  for (const p of found) {
    const name = library(p.message, job.files.find((f) => f.path === p.file)?.lines[(p.line ?? 0) - 1] ?? '');
    if (name) throw notIncluded(name, language);
  }
  return found;
}

/** Splits files into programs: each file with a main function, together with the files that have none. */
function programsIn(files: ProjectFile[], main: RegExp): ProjectFile[][] {
  const starts = files.filter((f) => main.test(textOf(f)));
  return starts.length ? starts.map((s) => files.filter((f) => f === s || !starts.includes(f))) : files.length ? [files] : [];
}

/** Returns the program that a run starts, and the file with its main function, or undefined when there's no main function yet. */
function mainProgram(files: ProjectFile[], main: RegExp, last?: string): { start: ProjectFile; paths: string[] } | undefined {
  const start = startFile(files.filter((f) => main.test(textOf(f))), last);
  return start && { start, paths: programsIn(files, main).find((p) => p.includes(start))!.map((f) => f.path) };
}

/** Returns a file's name with another ending: main.exe for src/main.c. */
function named(file: ProjectFile, ending: string): string {
  return path.basename(file.path).replace(/\.\w+$/, ending);
}

/**
 * Names the job's temporary folder from the lesson's: Java and C's assembler can't read a path with letters outside
 * Windows' older code pages, and the learner's name can have those.
 */
function outFolder(job: Job): string {
  return path.relative(job.folder, job.temp);
}

// ---- C and C++ ----

/** Returns the compiler for C or C++ beside the one that was found: g++.exe beside gcc.exe. */
function compiler(program: string, language: string): string {
  const clang = path.basename(program).toLowerCase().startsWith('clang');
  return path.join(path.dirname(program), language === 'cpp' ? (clang ? 'clang++.exe' : 'g++.exe') : clang ? 'clang.exe' : 'gcc.exe');
}

/** The options every C or C++ command gets: today's C++, and printf the way C describes it, which Windows' own library doesn't do. */
function compilerOptions(job: Job, language: string): string[] {
  if (language !== 'cpp') return ['-D__USE_MINGW_ANSI_STDIO=1'];
  const newest = /^clang/i.test(path.basename(job.program)) ? 17 : 14; // the first with this name for C++23
  return [`-std=gnu++${job.version[0] >= newest ? '23' : '20'}`];
}

/**
 * True if C code includes a file from outside the lesson, or one whose name can't be read off: a message about a file
 * like that could show what's in it. `from` is the code's own file, and `paths` are the lesson's: src/main.c can include
 * "../include/player.h". Comments are allowed for, not taken out: a text can look like the start of one.
 */
export function includesElsewhere(code: string, from = '', paths: string[] = []): boolean {
  const text = code.replace(/\\[^\S\n]*\n/g, '');
  if (/(?<!#[^\S\n]*ifn?def[^\S\n]+|\bdefined[^\S\n]*\(?[^\S\n]*)\b__has_(?:include(?:_next)?|embed)\b(?!\s*\(\s*<\w[\w+-]*(?:[./]\w[\w+-]*)*>)/.test(text)) return true; // it looks for the file
  return [...text.matchAll(/(?:^|\*\/)[^\S\n]*(?:#|%:|\?\?=)(?:[^\S\n]|\/\*(?:[^*]|\*(?!\/))*\*\/)*(?:include(?:_next)?|import|embed)\b(.*)$/gm)].some(([, rest]) => {
    const name = /^\s*(?:<([^>]+)>|"([^"]+)")/.exec(rest);
    const file = name?.[1] ?? name?.[2];
    if (name?.[2] && paths.includes(path.posix.join(path.posix.dirname(from), name[2]))) return false;
    return !file || /^\s*[\\/]|:|(^|[\\/])\.\.([\\/]|$)/.test(file);
  });
}

const SAME_AGAIN = '-Wl,--no-insert-timestamp'; // the same code makes the same program, so an antivirus checks it only once

/** Lists the C and C++ files to compile: headers are only included. */
function sources(job: Job, ...languages: string[]): ProjectFile[] {
  return filesIn(job, ...languages).filter((f) => !/\.(h|hh|hpp)$/i.test(f.path));
}

export const c: Toolchain = {
  id: 'c',
  languages: ['c', 'cpp'],
  programs: ['gcc.exe', 'g++.exe', 'clang.exe', 'clang++.exe'],
  look: () => [
    which('gcc'),
    ...['ucrt64', 'mingw64'].map((kind) => `C:\\msys64\\${kind}\\bin\\gcc.exe`),
    ...['C:\\mingw64', 'C:\\MinGW', 'C:\\TDM-GCC-64', 'C:\\w64devkit'].map((folder) => path.join(folder, 'bin', 'gcc.exe')),
    inside('ProgramFiles', 'CodeBlocks', 'MinGW', 'bin', 'gcc.exe'),
    ...fromWinget(/^BrechtSanders\.WinLibs/i, 'mingw64', 'bin', 'gcc.exe'),
    which('clang'),
    languagesFolder('w64devkit', 'bin', 'gcc.exe'),
  ],
  version: { args: ['--version'], pattern: /(?:gcc|g\+\+|clang)\b.*?(\d+)\.(\d+)\.\d+/i, min: [10, 0] },
  sample: { path: 'main.c', code: '#include <stdio.h>\nint main(void) {\n  printf("Hello");\n  return 0;\n}' },
  download: { step: 'gcc', mb: 77, disk: 320, from: 'w64devkit, from GitHub' },
  async check(job) {
    const paths = pathsIn(job, 'c', 'cpp');
    if (filesIn(job, 'c', 'cpp').some((f) => includesElsewhere(textOf(f), f.path, paths))) throw new CannotCheck('The code includes files from outside the lesson.');
    const problems: Problem[] = [];
    for (const language of ['c', 'cpp']) {
      const files = sources(job, language).map((f) => f.path);
      if (!files.length) continue;
      const args = ['-fsyntax-only', '-fdiagnostics-color=never', '-fmax-errors=5', ...compilerOptions(job, language), ...files];
      const res = await exec(job, args, {}, compiler(job.program, language));
      problems.push(
        ...mistakesIn(res, job, language, (message, line) => {
          // <SFML/Graphics.hpp> belongs to a library that isn't here; "player.h" would be a file that the lesson forgot.
          const header = /^'?([^:']+)'?(?:: No such file or directory| file not found)/.exec(message)?.[1];
          return line.includes('<') ? header : undefined;
        }),
      );
    }
    return problems;
  },
  run(job) {
    const main = mainProgram(sources(job, 'c', 'cpp'), /\bmain\s*\(/, job.last);
    if (!main) return [];
    const files = job.files.filter((f) => main.paths.includes(f.path));
    const language = files.some((f) => f.language === 'cpp') ? 'cpp' : 'c';
    const program = compiler(job.program, language);
    const exe = named(main.start, '.exe');
    const args = [
      ...compilerOptions(job, language),
      ...main.paths,
      '-o',
      path.join(outFolder(job), exe),
      ...(/[^\x00-\x7f]/.test(job.temp) ? ['-save-temps=obj'] : []), // GCC's own files go beside the program too, not in %TEMP%
      ...(path.basename(program).startsWith('clang') ? [] : ['-static', SAME_AGAIN]), // static: it starts without the compiler's own libraries
      ...(files.some((f) => /#\s*include\s*<print>/.test(textOf(f))) ? ['-lstdc++exp'] : []),
    ];
    return [
      { program, args, show: `${path.basename(program, '.exe')} ${main.paths.join(' ')} -o ${exe}` },
      { program: path.join(job.temp, exe), args: [], show: `.\\${exe}`, fresh: true },
    ];
  },
};

// ---- Java and Kotlin ----

const JAVA_MAIN = /\bvoid\s+main\s*\(/;
const JAVA_UTF8 = ['stdin', 'stdout', 'stderr', 'file'].map((name) => `-D${name}.encoding=UTF-8`);

/** Adds the package that a Java or Kotlin file says it's in to the name of one of its classes. */
function withPackage(file: ProjectFile, name: string): string {
  const own = /^\s*package\s+([\w.]+)/m.exec(textOf(file))?.[1];
  return own ? `${own}.${name}` : name;
}

/** Returns the class with a Java file's main function: the one with the file's name, else the last one that starts before it. */
function javaClass(file: ProjectFile): string {
  const code = textOf(file);
  const before = [...code.slice(0, code.search(JAVA_MAIN)).matchAll(/^(?:\w+ +)*(?:class|record|enum|interface) +(\w+)/gm)].map((m) => m[1]);
  const own = named(file, '');
  return withPackage(file, !before.length || before.includes(own) ? own : before[before.length - 1]); // Java 25 needs no class around main
}

export const java: Toolchain = {
  id: 'java',
  languages: ['java'],
  programs: ['javac.exe'],
  look: () => [
    inside('JAVA_HOME', 'bin', 'javac.exe'),
    which('javac'),
    ...['Eclipse Adoptium', 'Java', 'Microsoft', 'Amazon Corretto', 'Zulu', 'BellSoft'].flatMap((maker) => inFolders(inside('ProgramFiles', maker), /jdk|zulu/i, 'bin', 'javac.exe')),
    ...inFolders(inside('USERPROFILE', '.jdks'), /\d/, 'bin', 'javac.exe'), // the ones that IntelliJ downloads
    languagesFolder('java', 'bin', 'javac.exe'),
  ],
  version: { args: ['-version'], pattern: /^javac (\d+)\.(\d+)/m, min: [17, 0] },
  sample: { path: 'Main.java', code: 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello");\n    }\n}' },
  download: { step: 'java', mb: 141, disk: 304, from: 'Eclipse Temurin, from GitHub' },
  async check(job) {
    // -proc:none: nothing that comes with a library runs while compiling.
    const args = ['-J-Duser.language=en', '-J-Dstderr.encoding=UTF-8', '-proc:none', '-nowarn', '-Xmaxerrs', '10', '-encoding', 'UTF-8', '-cp', outFolder(job), '-d', outFolder(job), ...pathsIn(job, 'java')];
    const res = await exec(job, args, { JDK_JAVAC_OPTIONS: '' });
    return mistakesIn(res, job, 'java', (message) => /^package (?!javax?\b)([\w.]+) does not exist/.exec(message)?.[1]);
  },
  run(job) {
    const files = filesIn(job, 'java');
    const start = startFile(files.filter((f) => JAVA_MAIN.test(textOf(f))), job.last);
    if (!start) return [];
    const paths = files.map((f) => f.path);
    return [
      { program: job.program, args: ['-encoding', 'UTF-8', '-d', outFolder(job), ...paths], show: `javac ${paths.join(' ')}` },
      { program: path.join(path.dirname(job.program), 'java.exe'), args: [...JAVA_UTF8, '-cp', outFolder(job), javaClass(start)], show: `java ${javaClass(start)}` },
    ];
  },
};

const KOTLIN_MAIN = /^(?:suspend\s+)?fun\s+main\s*\(/m;

/** Returns Kotlin's libraries that programs can use: its own, and the one for coroutines that comes with the compiler. */
function kotlinLibraries(program: string): string[] {
  return ['kotlin-stdlib.jar', 'kotlinx-coroutines-core-jvm.jar'].map((name) => path.join(path.dirname(program), '..', 'lib', name));
}

/** The command that starts Kotlin's compiler, as its kotlinc.bat does: it's a Java program. */
function kotlinc({ program, helper }: Pick<Found, 'program' | 'helper'>): [string, ...string[]] {
  const lib = path.join(path.dirname(program), '..', 'lib');
  const quiet = helper!.version[0] >= 24 ? ['--enable-native-access=ALL-UNNAMED', '--sun-misc-unsafe-memory-access=allow'] : [];
  const start = ['-cp', path.join(lib, 'kotlin-preloader.jar'), 'org.jetbrains.kotlin.preloading.Preloader', '-cp', path.join(lib, 'kotlin-compiler.jar'), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler'];
  return [path.join(path.dirname(helper!.program), 'java.exe'), '-Xmx512M', ...JAVA_UTF8, ...quiet, ...start];
}

export const kotlin: Toolchain = {
  id: 'kotlin',
  languages: ['kotlin'],
  needs: 'java',
  programs: ['kotlinc.bat'],
  look: () => [which('kotlinc'), 'C:\\kotlinc\\bin\\kotlinc.bat', inside('USERPROFILE', 'scoop', 'apps', 'kotlin', 'current', 'bin', 'kotlinc.bat'), languagesFolder('kotlin', 'bin', 'kotlinc.bat')],
  launch: kotlinc,
  version: { args: ['-version'], pattern: /\bkotlinc-jvm (\d+)\.(\d+)/, min: [1, 9] },
  sample: { path: 'main.kt', code: 'fun main() {\n    println("Hello")\n}' },
  download: { step: 'kotlin', mb: 92, disk: 99, from: 'JetBrains, from GitHub' },
  async check(job) {
    const [program, ...start] = kotlinc(job);
    const res = await exec(job, [...start, '-nowarn', '-cp', kotlinLibraries(job.program).join(';'), '-d', outFolder(job), ...pathsIn(job, 'kotlin')], {}, program);
    return mistakesIn(res, job, 'kotlin', (message, line) => (/^unresolved reference/i.test(message) ? /^\s*import\s+(?!(?:kotlin|java|javax)\.)([\w.]*\w)/.exec(line)?.[1] : undefined));
  },
  run(job) {
    const files = filesIn(job, 'kotlin');
    const start = startFile(files.filter((f) => KOTLIN_MAIN.test(textOf(f))), job.last);
    if (!start) return [];
    const [program, ...compile] = kotlinc(job);
    const libraries = kotlinLibraries(job.program);
    const paths = files.map((f) => f.path);
    const name = named(start, '').replace(/\W/g, '_');
    const main = withPackage(start, `${name[0].toUpperCase()}${name.slice(1)}Kt`); // the class that Kotlin puts main in
    return [
      { program, args: [...compile, '-cp', libraries.join(';'), '-d', outFolder(job), ...paths], show: `kotlinc ${paths.join(' ')}` },
      { program, args: [...JAVA_UTF8, '-cp', [outFolder(job), ...libraries].join(';'), main], show: `kotlin ${main}` },
    ];
  },
};

// ---- C# ----

const USUAL_NAMESPACES = ['System', 'System.Collections.Generic', 'System.IO', 'System.Linq', 'System.Net.Http', 'System.Threading', 'System.Threading.Tasks'];

/**
 * Writes the options for C#'s compiler into the job's temporary folder, and what .NET needs to start the program there.
 * Returns the compiler's arguments and the program. "dotnet build" isn't used, because a project's files can make it
 * run other programs.
 */
function csharpJob(job: Job): { compile: string[]; program: string } {
  const files = filesIn(job, 'csharp');
  const code = files.map(textOf).join('\n');
  const [major, minor] = job.version;
  const own = new RegExp(`^${major}\\.${minor}\\.`);
  const at = path.dirname(job.program);
  const desktop = /\bSystem\.(?:Windows|Drawing)\b/.test(code); // windows and buttons
  const references = ['NETCore', ...(desktop ? ['WindowsDesktop'] : [])].flatMap((kind) => {
    const folder = inFolders(path.join(at, 'packs', `Microsoft.${kind}.App.Ref`), own, 'ref', `net${major}.${minor}`)[0];
    return folder && existsSync(folder) ? readdirSync(folder).filter((n) => n.endsWith('.dll')).map((n) => `-r:"${path.join(folder, n)}"`) : [];
  });
  const program = path.join(job.temp, `${named(startFile(files, undefined, /\bstatic\b.*\bMain\s*\(/)!, '')}.dll`);
  const usings = path.join(job.temp, 'usings.cs');
  // New projects get these by themselves, so newer videos don't write any; older ones write all that they need.
  writeFileSync(usings, /^\s*using\s+System\s*;/m.test(code) ? '' : USUAL_NAMESPACES.map((n) => `global using ${n};`).join('\n'));
  const options = path.join(job.temp, 'options.rsp');
  writeFileSync(options, ['-nologo', '-nostdlib', '-unsafe', '-warn:0', '-utf8output', '-preferreduilang:en', `-out:"${program}"`, ...references, `"${usings}"`, ...files.map((f) => `"${f.path}"`)].join('\n'));
  const framework = { name: `Microsoft.${desktop ? 'WindowsDesktop' : 'NETCore'}.App`, version: `${major}.${minor}.0` };
  writeFileSync(program.replace(/dll$/, 'runtimeconfig.json'), JSON.stringify({ runtimeOptions: { framework } }));
  const compiler = inFolders(path.join(at, 'sdk'), own, 'Roslyn', 'bincore', 'csc.dll')[0] ?? 'csc.dll';
  return { compile: [compiler, '-noconfig', `@${options}`], program }; // csc ignores -noconfig in the file
}

export const csharp: Toolchain = {
  id: 'csharp',
  languages: ['csharp'],
  programs: ['dotnet.exe'],
  look: () => [which('dotnet'), inside('ProgramFiles', 'dotnet', 'dotnet.exe'), inside('LOCALAPPDATA', 'Microsoft', 'dotnet', 'dotnet.exe'), inside('USERPROFILE', '.dotnet', 'dotnet.exe'), languagesFolder('dotnet', 'dotnet.exe')],
  version: { args: ['--list-sdks'], pattern: /^(\d+)\.(\d+)\.\S+ \[.+\]\s*$(?![\s\S]*\S)/m, min: [8, 0], other: 'This .NET can only run programs. Making them takes the .NET SDK, which has a compiler too.' }, // the last is the newest
  sample: { path: 'Program.cs', code: 'Console.WriteLine("Hello");' },
  download: { step: 'dotnet', mb: 304, disk: 812, from: 'Microsoft' },
  async check(job) {
    const res = await exec(job, csharpJob(job).compile);
    return mistakesIn(res, job, 'csharp', (message, line) => (/^CS(?:0246|0234)\b/.test(message) ? /^\s*(?:global\s+)?using\s+(?:static\s+)?(?!System\b)([\w.]+)\s*;/.exec(line)?.[1] : undefined), /^(.+?)\((\d+),\d+\): error (CS\d+: .+)$/gm);
  },
  run(job) {
    if (!filesIn(job, 'csharp').length) return [];
    const { compile, program } = csharpJob(job);
    const name = path.basename(program);
    return [
      { program: job.program, args: compile, show: `csc ${pathsIn(job, 'csharp').join(' ')} -out:${name}` },
      { program: job.program, args: [program], show: `dotnet ${name}` },
    ];
  },
};

// ---- Go ----

const GO_MAIN = /^func\s+main\s*\(\s*\)/m;
const GO_QUIET = { GOTOOLCHAIN: 'local', GOPROXY: 'off', GOENV: 'off', GOFLAGS: '', GOWORK: 'off', CGO_ENABLED: '0' }; // no other version of Go, no downloads, no C code

export const go: Toolchain = {
  id: 'go',
  languages: ['go'],
  reads: ['text', 'json', 'html', 'css', 'sql'], // for //go:embed, which only takes files from the lesson's folder
  programs: ['go.exe'],
  look: () => [which('go'), inside('ProgramFiles', 'Go', 'bin', 'go.exe'), 'C:\\Go\\bin\\go.exe', ...inFolders(inside('USERPROFILE', 'sdk'), /^go\d/i, 'bin', 'go.exe'), languagesFolder('go', 'bin', 'go.exe')],
  version: { args: ['version'], pattern: /^go version go(\d+)\.(\d+)/m, min: [1, 22] },
  sample: { path: 'main.go', code: 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("Hello")\n}' },
  download: { step: 'go', mb: 79, disk: 270, from: 'go.dev' },
  async check(job) {
    const problems: Problem[] = [];
    for (const [i, program] of programsIn(filesIn(job, 'go'), GO_MAIN).entries()) {
      const res = await exec(job, ['build', '-gcflags=-e', '-o', path.join(job.temp, `${i}.exe`), ...program.map((f) => f.path)], GO_QUIET);
      const found = mistakesIn(res, job, 'go', (message) => /^no required module provides package ([^\s:;]+)|^package (\S+[./]\S+) is not in std/.exec(message)?.slice(1).find(Boolean), /^(.+?\.go):(\d+):(?:\d+:)? (.+)$/gm);
      problems.push(...found.map((p) => ({ ...p, message: p.message.replace(/ \([a-z]:[^)]*\)$/i, '') }))); // where Go looked on this PC
    }
    return problems;
  },
  run(job) {
    const main = mainProgram(filesIn(job, 'go').filter((f) => !f.path.endsWith('_test.go')), GO_MAIN, job.last); // "go run" refuses tests
    return main ? [{ program: job.program, args: ['run', ...main.paths], show: `go run ${main.paths.join(' ')}`, env: GO_QUIET, fresh: true }] : [];
  },
};

// ---- Rust and Dart ----

const RUST_MAIN = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+main\s*\(/m;

const OWN_LINKER = ['-C', 'link-self-contained=yes', '-C', `link-arg=${SAME_AGAIN}`]; // it would pick any gcc on the PATH, and not every one can link Rust

/** Returns where Learn to Code's download of Rust is. */
const OWN_RUST = () => languagesFolder('rust', 'bin', 'rustc.exe');

/** The options that every Rust command gets: the edition of the language, from the lesson's Cargo.toml if it has one. */
function rustOptions(job: Job): string[] {
  const cargo = job.files.find((f) => /(?:^|\/)cargo\.toml$/i.test(f.path));
  return ['--edition', /^\s*edition\s*=\s*["'](\d{4})/m.exec(cargo ? textOf(cargo) : '')?.[1] ?? '2021'];
}

/**
 * True if Rust code puts other files, or this PC's settings, into the program, where a message could show them: with
 * include!, env! and the like, also under another name, or with #[path = "…"]. A comment right after such a word counts too,
 * and so does the word anywhere in code with a macro that puts a ! or a = after a name it gets.
 */
export function takesInOthers(code: string): boolean {
  const text = code.replace(/[\u0085\u200e\u200f]/g, ' '); // spaces for Rust, but not for \s
  if (/\bmacro(?:_rules\b|\s*\/[/*]|\s+\w+\s*[({])/.test(text) && /\$\w+\s*(?:!(?!=)|=(?![=>])|\/[/*])/.test(text) && /\b(?:include|env|path)\b/.test(text)) return true;
  if (/\bcfg_attr\b/.test(text) && /[(,]\s*(?:\/\/[^\n]*\n\s*)*(?:r#)?path\s*(?:=(?!=)|\/[/*])/.test(text)) return true; // elsewhere, that's an argument: println!("{path}", path = file)
  return /\b(?:include_str|include_bytes|option_env)\b|\b(?:include|env)\s*(?:!(?!=)|as\b|\/[/*])|(?:\[\s*(?:\/\/[^\n]*\n\s*)*|\*\/\s*)(?:r#)?path\s*(?:=(?!=)|\/[/*])/.test(text);
}

export const rust: Toolchain = {
  id: 'rust',
  languages: ['rust'],
  programs: ['rustc.exe'],
  look: () => [which('rustc'), inside('USERPROFILE', '.cargo', 'bin', 'rustc.exe'), OWN_RUST()],
  version: { args: ['--version'], pattern: /^rustc (\d+)\.(\d+)/m, min: [1, 70] },
  sample: { path: 'main.rs', code: 'fn main() {\n    println!("Hello");\n}' },
  download: { step: 'rust', mb: 217, disk: 765, from: 'rust-lang.org' },
  async check(job) {
    const files = filesIn(job, 'rust');
    if (files.some((f) => takesInOthers(textOf(f)))) throw new CannotCheck('The Rust code takes in other files or settings.');
    const problems: Problem[] = [];
    const starts = files.filter((f) => RUST_MAIN.test(textOf(f)));
    for (const [i, start] of (starts.length ? starts : [startFile(files)!]).entries()) { // the other files belong to it
      const res = await exec(job, [...rustOptions(job), '--crate-type', starts.length ? 'bin' : 'lib', '--emit=metadata', '--error-format=short', '-A', 'warnings', '-o', path.join(job.temp, `${i}.rmeta`), start.path]);
      problems.push(...mistakesIn(res, job, 'rust', (message) => /\b(?:unresolved import|unlinked crate|find crate for|module or crate) `(?!(?:std|core|alloc|crate|self|super)\b)(\w+)/.exec(message)?.[1]));
    }
    return problems;
  },
  run(job) {
    const start = startFile(filesIn(job, 'rust').filter((f) => RUST_MAIN.test(textOf(f))), job.last);
    if (!start) return [];
    const exe = path.join(job.temp, named(start, '.exe'));
    return [
      { program: job.program, args: [...rustOptions(job), ...(job.program === OWN_RUST() ? OWN_LINKER : []), start.path, '-o', exe], show: `rustc ${start.path} -o ${path.basename(exe)}` },
      { program: exe, args: [], show: `.\\${path.basename(exe)}`, fresh: true },
    ];
  },
};

const DART_MAIN = /^(?:(?:void|Future<void>|Future)\s+)?main\s*\(/m;
const DART_HIDDEN = /\b(?:import|export|part)\s*(?:\/[/*](?<!\/\/[^\n]*\n\s*\/[/*])|r["']|\"{3}|'{3}|(["'])[^"'\n]*(?:\\|\1\s*r?["']|\1[^;]*\bif\b))/; // a file's name in codes, in parts, after a comment (not in one that goes on in the next line) or after an "if"
const DART_QUIET = '--suppress-analytics'; // Dart's own tools report to Google otherwise

export const dart: Toolchain = {
  id: 'dart',
  languages: ['dart'],
  programs: ['dart.exe'],
  look: () => {
    const flutter = which('flutter');
    return [
      which('dart'),
      ...(flutter ? [path.join(path.dirname(flutter), 'cache', 'dart-sdk', 'bin', 'dart.exe')] : []), // Flutter has its own Dart
      'C:\\tools\\dart-sdk\\bin\\dart.exe',
      ...fromWinget(/^Google\.DartSDK/i, 'dart-sdk', 'bin', 'dart.exe'),
      languagesFolder('dart', 'bin', 'dart.exe'),
    ];
  },
  version: { args: ['--version'], pattern: /^Dart SDK version: (\d+)\.(\d+)/m, min: [3, 0] },
  sample: { path: 'main.dart', code: "void main() {\n  print('Hello');\n}" },
  download: { step: 'dart', mb: 232, disk: 649, from: 'Google' },
  async check(job) {
    if (filesIn(job, 'dart').some((f) => DART_HIDDEN.test(textOf(f))) || usesOthers(job, 'dart', /\b(?:import|export|part)\s*["']([^"'\n]+)/g)) throw new CannotCheck('The Dart code uses files from outside the lesson.');
    const problems: Problem[] = [];
    for (const [i, program] of programsIn(filesIn(job, 'dart'), DART_MAIN).entries()) {
      const start = program.find((f) => DART_MAIN.test(textOf(f))) ?? startFile(program)!; // it names the other files
      const res = await exec(job, [DART_QUIET, 'compile', 'kernel', start.path, '-o', path.join(job.temp, `${i}.dill`)]);
      problems.push(...mistakesIn(res, job, 'dart', (message) => /\bpackage:?\s*'?(\w+)/.exec(message)?.[1]));
    }
    return problems;
  },
  run(job) {
    const start = startFile(filesIn(job, 'dart').filter((f) => DART_MAIN.test(textOf(f))), job.last);
    return start ? [{ program: job.program, args: [DART_QUIET, 'run', start.path], show: `dart run ${start.path}` }] : [];
  },
};
