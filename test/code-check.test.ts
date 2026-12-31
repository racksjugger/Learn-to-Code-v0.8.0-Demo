// The checks of lessons in other languages. The ones that start a language's program only run
// where it's installed; the sample lessons are tiny, and none of them is ever run.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { languageInfo, LANGUAGE_TABLE, runLanguage } from '../shared/languages';
import { checkCode, checkWith, downloadsFor, findToolchain, tryProgram, type FindOptions } from '../src/code/check';
import { CannotCheck, exec, inFolders, isTakenIn, languagesFolder, ownFile, type Found, type Job, type Toolchain } from '../src/code/common';
import { includesElsewhere, takesInOthers } from '../src/code/compiled';
import { TOOLCHAINS, toolchainOf } from '../src/code/toolchains';
import type { ProjectFile } from '../src/pipeline/steps';

const RESOURCES = path.join(__dirname, '..', 'resources');
const o: FindOptions = { languagePaths: () => ({}), resources: RESOURCES };

/** A lesson file from its text. */
function file(name: string, language: string, code: string): ProjectFile {
  return { path: name, language, lines: code.split('\n') };
}

/** A job for a run's commands, with files that aren't on the disk. */
function job(files: ProjectFile[], program: string, version: [number, number] = [14, 1]): Job {
  return { files, program, version, folder: 'C:\\lesson', temp: 'C:\\out', resources: 'C:\\ext\\resources' };
}

describe('the table of programs', () => {
  it('has a check and a run for exactly the languages that the table says can be run', () => {
    const table = LANGUAGE_TABLE.filter((l) => l.runs).map((l) => l.id).sort();
    expect(TOOLCHAINS.flatMap((t) => [...t.languages, ...(t.alsoRuns ?? [])]).sort()).toEqual(table);
    for (const t of TOOLCHAINS) expect(languageInfo(t.languages[0])?.files).toContain(path.extname(t.sample.path).slice(1).toLowerCase());
  });

  it('gives a lesson with a page the preview, and any other the language it runs', () => {
    expect(runLanguage({ files: [{ path: 'index.html', language: 'html' }, { path: 'script.js', language: 'javascript' }] })).toBeUndefined();
    expect(runLanguage({ files: [{ path: 'data.json', language: 'json' }, { path: 'main.py', language: 'python' }] })).toBe('python');
    expect(runLanguage({ files: [{ path: 'main.sql', language: 'sql' }, { path: 'app.py', language: 'python' }] })).toBe('python');
    expect(runLanguage({ files: [{ path: 'Main.hs', language: 'haskell' }] })).toBeUndefined();
  });
});

describe('C includes from outside the lesson', () => {
  it('finds them however they’re written', () => {
    for (const line of [
      '#include "C:/Users/me/.ssh/id_rsa"',
      '#include "../secret.h"',
      '#include </etc/passwd>',
      '  #  include "a/../../b.h"',
      '%:include "D:\\\\x"',
      '#inc\\\nlude "../x"',
      '#include NAME',
      '#include /* a */ "../x"',
      '/* a */ #include "../x"',
      'char *a = "/*";\n#include "../x"\nchar *b = "*/";',
      '#embed "/etc/passwd"',
      '#import "../x"',
      'char *a = "/*";\n/**/ #include "../x"\nchar *b = "*/";',
      'char *a = "/*";\n#/**/include "../x"\nchar *b = "*/";',
      '#inc\\ \nlude "../x"',
      '#if __has_include("//server/x")',
      '#define LOOK __has_include',
    ])
      expect(includesElsewhere(`int x;\n${line}\n`), line).toBe(true);
  });

  it('leaves the lesson’s own and the language’s headers alone', () => {
    expect(includesElsewhere('#include <stdio.h>\n#include "player.h"\n#include "lib/player.h"\n#include <sys/stat.h>\n#if __has_include(<format>)\n#endif\n#ifdef __has_include\n#if defined(__has_include) && __has_include(<optional>)\n#endif\n#endif\nputs("#include ../x");')).toBe(false);
    const paths = ['src/main.c', 'include/player.h'];
    expect(includesElsewhere('#include "../include/player.h"', 'src/main.c', paths)).toBe(false);
    for (const code of ['#include "../include/other.h"', '#include "../../include/player.h"', '#include <../include/player.h>']) expect(includesElsewhere(code, 'src/main.c', paths), code).toBe(true);
  });

  it('reads code with very many comments quickly', () => {
    const start = Date.now();
    expect(includesElsewhere('#/* a */'.repeat(100) + '/* a */'.repeat(20_000))).toBe(false);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

describe('Rust that puts other files or settings into a message', () => {
  it('is found however it’s written', () => {
    for (const code of ['compile_error!(include_str!("C:/x"))', 'use std::include_str as x;', 'use std::env as e;\ncompile_error!(e!("USERNAME"));', 'env /* a */ !("USERNAME")', '#[path = "C:/x.rs"]\nmod x;', '#[cfg_attr(all(), path = "C:/x.rs")]\nmod x;', 'macro_rules! m { ($x:ident) => { $x!("USERNAME") } }\nm!(env);', 'macro_rules! m { ($a:tt $x:tt) => { $x!("USERNAME") } }\nm!(1 env);', 'macro_rules! m { ($p:ident) => { #[$p = "C:/x.rs"] mod x; } }\nm!(path);', 'const A: &str = "/*";\ncompile_error!(env/**/!("USERNAME"));\nconst B: &str = "*/";', '#[cfg_attr(all(), // a\npath = "C:/x.rs")]\nmod x;', 'env\u200e!("USERNAME")', '#[cfg_attr(not(a = "]"), path = "C:/x.rs")]\nmod x;'])
      expect(takesInOthers(code), code).toBe(true);
  });

  it('doesn’t mean a program with arguments, or a variable called path', () => {
    expect(takesInOthers('use std::env;\nmod player;\n#[derive(Debug)]\nstruct A;\nfn main() {\n    let mut path = "a.txt"; // the path = where it is\n    path = "b.txt";\n    if path == "b" { println!("{}", path) }\n    let args: Vec<String> = env::args().collect();\n}')).toBe(false);
    for (const code of ['println!("Reading {path}", path = file);', 'if env != "prod" {}', 'use std::env;\nmacro_rules! square { ($x:expr) => { $x * $x }; }\nlet path = square!(2); // include it']) expect(takesInOthers(code), code).toBe(false);
  });
});

describe('PowerShell that takes in modules', () => {
  it('isn’t given to the parser, which would open them, and the ones that they name', async () => {
    const check = (code: string) => toolchainOf('powershell')!.check(job([file('main.ps1', 'powershell', code)], 'C:\\gone\\powershell.exe'));
    for (const code of ['using module \\\\server\\x', 'using namespace System; using module C:\\x', 'using <# a #> module ..\\x', 'using \`\n module C:\\x', 'using module .\\helper.psm1', "using assembly 'C:\\x.dll'", 'Using Assembly ..\\x.dll', "configuration A {\n  Import-DscResource -ModuleName '\\\\server\\x'\n}"]) await expect(check(code), code).rejects.toThrow(/takes in modules/);
    for (const code of ['using namespace System.IO', 'using assembly System.Windows.Forms\n$x', 'Invoke-Command { $using:module }', '# using modules', '$x = 1\n# This is using module PSReadLine']) await expect(check(code), code).rejects.toThrow(/missing/); // this one was started
  });
});

describe('Dart that names a file in another way', () => {
  it('isn’t given to the compiler', async () => {
    for (const line of ["import '../x.dart';", "import'../x.dart';", "import '\\x2e./x.dart';", "import '.' './x.dart';", "import /* a */ '../x.dart';", "import r'../x.dart';", "import '''../x.dart''';", "import 'a.dart' if (dart.library.io) '../x.dart';"])
      await expect(toolchainOf('dart')!.check(job([file('main.dart', 'dart', line)], 'C:\\gone\\dart.exe')), line).rejects.toThrow(/outside the lesson/);
    const code = '// This is the first part\n// of the lesson.\nvoid main() {}';
    await expect(toolchainOf('dart')!.check(job([file('main.dart', 'dart', code)], 'C:\\gone\\dart.exe'))).rejects.toThrow(/missing/); // this one was started
  });
});

describe('the commands of a run', () => {
  const show = (language: string, files: ProjectFile[], program: string) => toolchainOf(language)!.run(job(files, program)).map((c) => c.show);

  it('starts the main file: by its name, by what it says, or because no other file mentions it', () => {
    const helper = file('helper.py', 'python', 'def hi():\n    print("hi")');
    expect(show('python', [helper, file('main.py', 'python', 'import helper')], 'C:\\p\\python.exe')).toEqual(['python main.py']);
    expect(show('python', [helper, file('game.py', 'python', 'import helper\nhelper.hi()')], 'C:\\p\\python.exe')).toEqual(['python game.py']);
    expect(show('python', [file('main.py', 'python', 'x = 1'), file('game.py', 'python', 'if __name__ == "__main__":\n    pass')], 'C:\\p\\python.exe')).toEqual(['python game.py']);
    expect(show('python', [file('notes.txt', 'text', 'hello')], 'C:\\p\\python.exe')).toEqual([]);
  });

  it('starts the file the learner worked on last, when that’s a program of its own', () => {
    const files = [file('randomNums.R', 'r', '# some random numbers\nrunif(1)'), file('random.R', 'r', 'num <- 3')];
    const start = (last?: string) => toolchainOf('r')!.run({ ...job(files, 'C:\\r\\Rscript.exe'), last }).map((c) => c.show);
    expect(start('random.R')).toEqual(['Rscript random.R']);
    expect(start('randomNums.R')).toEqual(['Rscript randomNums.R']);
    expect(start('notes.txt')).toEqual(['Rscript randomNums.R']);
    const java = [file('Main.java', 'java', 'class Main {\n    public static void main(String[] args) {}\n}'), file('Dog.java', 'java', 'class Dog {}')];
    expect(toolchainOf('java')!.run({ ...job(java, 'C:\\jdk\\bin\\javac.exe'), last: 'Dog.java' })[1].show).toBe('java Main'); // Dog can't start by itself
  });

  it('knows how code takes in another file, and doesn’t mind its name in other words', () => {
    const takesIn = (name: string, line: string) => isTakenIn(file(name, '', ''), [file(name, '', ''), file('other.txt', '', `x\n${line}`)]);
    for (const [name, line] of [['helper.py', 'from helper import hi'], ['helper.R', 'source("helper.R")'], ['lib/helper.lua', 'local h = require("lib.helper")'], ['helper.rb', "require_relative 'helper'"], ['helper.php', "include_once 'helper.php';"], ['helper.sh', './helper.sh'], ['helper.ps1', '. .\\helper.ps1'], ['helper.jl', 'include("helper.jl")'], ['helper.ts', "import { hi } from './helper';"]])
      expect(takesIn(name, line), line).toBe(true);
    for (const [name, line] of [['random.R', '# a random number'], ['loops.py', '# now some loops'], ['a.b.py', 'import axb']]) expect(takesIn(name, line), line).toBe(false);
  });

  it('compiles C into a folder of its own, with the header left out and only one main', () => {
    const files = [file('player.h', 'c', 'int score(void);'), file('player.c', 'c', 'int score(void) { return 1; }'), file('main.c', 'c', '#include "player.h"\nint main(void) { return score(); }')];
    const [compile, start] = toolchainOf('c')!.run(job(files, 'C:\\gcc\\bin\\gcc.exe'));
    expect(compile).toMatchObject({ program: 'C:\\gcc\\bin\\gcc.exe', show: 'gcc player.c main.c -o main.exe' });
    expect(compile.args).toEqual(expect.arrayContaining(['player.c', 'main.c', '-o', '..\\out\\main.exe', '-static'])); // not C:\\…, which can have letters that GCC's assembler can't read
    expect(compile.fresh).toBeUndefined();
    expect(start).toMatchObject({ program: 'C:\\out\\main.exe', args: [], show: '.\\main.exe', fresh: true }); // an antivirus may check it first
    const two = [file('one.c', 'c', 'int main(void) { return 1; }'), file('two.c', 'c', 'int main(void) { return 2; }')];
    expect(show('c', two, 'C:\\gcc\\bin\\gcc.exe')[0]).toBe('gcc one.c -o one.exe');
    expect(show('c', [file('player.c', 'c', 'int x;')], 'C:\\gcc\\bin\\gcc.exe')).toEqual([]); // no main yet
  });

  it('keeps GCC’s own files out of a temporary folder with letters that it can’t read', () => {
    const compile = (temp: string) => toolchainOf('c')!.run({ ...job([file('main.c', 'c', 'int main(void) {}')], 'C:\\gcc\\bin\\gcc.exe'), temp })[0].args;
    expect(compile('C:\\李\\out')).toContain('-save-temps=obj');
    expect(compile('C:\\out')).not.toContain('-save-temps=obj');
  });

  it('runs a PowerShell script in a folder with brackets in its name', async (t) => {
    const chain = toolchainOf('powershell')!;
    const found = await findToolchain(chain, o);
    if (!found) return t.skip();
    const folder = mkdtempSync(path.join(os.tmpdir(), "it's [2026] $x-"));
    try {
      writeFileSync(path.join(folder, 'main.ps1'), 'Get-Content notes.txt\nexit 3');
      writeFileSync(path.join(folder, 'notes.txt'), 'found');
      const own: Job = { ...job([file('main.ps1', 'powershell', '')], found.program), folder };
      const result = await exec(own, chain.run(own)[0].args);
      expect({ ...result, stdout: result.stdout.trim() }).toEqual({ code: 3, stdout: 'found', stderr: '' });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  it('runs TypeScript that takes in Node’s own modules by their short names', async (t) => {
    const chain = toolchainOf('typescript')!;
    const found = await findToolchain(chain, o);
    if (!found) return t.skip();
    const folder = mkdtempSync(path.join(os.tmpdir(), 'node-test-'));
    try {
      const code = 'import * as readline from "readline";\nimport { existsSync } from "fs";\nconsole.log(typeof readline.createInterface, existsSync("main.ts"));';
      writeFileSync(path.join(folder, 'main.ts'), code);
      const own = { ...job([file('main.ts', 'typescript', code)], found.program), folder };
      expect((await exec(own, chain.run(own)[0].args)).stdout.trim()).toBe('function true');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 30_000);

  it('uses g++ for C++, with today’s C++', () => {
    const [compile] = toolchainOf('cpp')!.run(job([file('main.cpp', 'cpp', '#include <print>\nint main() { std::println("hi"); }')], 'C:\\gcc\\bin\\gcc.exe'));
    expect(compile.program).toBe('C:\\gcc\\bin\\g++.exe');
    expect(compile.args).toEqual(expect.arrayContaining(['-std=gnu++23', '-lstdc++exp']));
    expect(toolchainOf('cpp')!.run(job([file('main.cpp', 'cpp', 'int main() {}')], 'C:\\gcc\\bin\\gcc.exe', [11, 2]))[0].args).toContain('-std=gnu++20');
  });

  it('compiles Java together, and starts the class with the main function', () => {
    const show2 = (...files: ProjectFile[]) => show('java', files, 'C:\\jdk\\bin\\javac.exe');
    const dog = file('Dog.java', 'java', 'public class Dog {\n    String name;\n}');
    const main = 'public class Main {\n    static class Cat {}\n    public static void main(String[] args) {}\n}';
    expect(show2(dog, file('Main.java', 'java', main))).toEqual(['javac Dog.java Main.java', 'java Main']);
    expect(show2(file('com/shop/Main.java', 'java', `package com.shop;\n\n${main}`))).toEqual(['javac com/shop/Main.java', 'java com.shop.Main']);
    expect(show2(file('Main.java', 'java', 'class Helper {}\n\nclass App {\n    public static void main(String[] args) {}\n}'))[1]).toBe('java App');
    expect(show2(file('Hello.java', 'java', 'void main() {\n    IO.println("hi");\n}'))[1]).toBe('java Hello'); // Java 25
    expect(show2(dog)).toEqual([]);
    const [, start] = toolchainOf('java')!.run(job([file('Main.java', 'java', main)], 'C:\\jdk\\bin\\javac.exe'));
    expect(start).toMatchObject({ program: 'C:\\jdk\\bin\\java.exe', args: expect.arrayContaining(['-Dstdout.encoding=UTF-8', '-cp', '..\\out', 'Main']) });
  });

  it('checks Java for a learner whose name has letters that Java can’t read in a path', async (t) => {
    const temp = mkdtempSync(path.join(os.tmpdir(), 'java-test-李-'));
    vi.stubEnv('TEMP', temp).stubEnv('TMP', temp);
    try {
      if (!(await findToolchain(toolchainOf('java')!, o))) return t.skip();
      expect((await checkCode([file('Main.java', 'java', 'class Main {\n    int x = "a";\n}')], o)).problems[0]).toMatch(/^Main\.java line 2: incompatible types/);
    } finally {
      vi.unstubAllEnvs();
      rmSync(temp, { recursive: true, force: true });
    }
  }, 60_000);

  it('starts Kotlin through Java, by the class that Kotlin makes', () => {
    const files = [file('src/main.kt', 'kotlin', 'package shop\n\nfun main() {\n    println("hi")\n}'), file('src/cart.kt', 'kotlin', 'package shop\n\nclass Cart')];
    const [compile, start] = toolchainOf('kotlin')!.run({ ...job(files, 'C:\\k\\bin\\kotlinc.bat', [2, 5]), helper: { program: 'C:\\jdk\\bin\\javac.exe', version: [25, 0] } });
    expect(compile).toMatchObject({ program: 'C:\\jdk\\bin\\java.exe', show: 'kotlinc src/main.kt src/cart.kt' });
    expect(compile.args).toEqual(expect.arrayContaining(['C:\\k\\lib\\kotlin-compiler.jar', '--enable-native-access=ALL-UNNAMED', '-d', '..\\out']));
    expect(start).toMatchObject({ program: 'C:\\jdk\\bin\\java.exe', show: 'kotlin shop.MainKt' });
    expect(start.args).toContain('..\\out;C:\\k\\lib\\kotlin-stdlib.jar;C:\\k\\lib\\kotlinx-coroutines-core-jvm.jar');
  });

  it('runs one Go program of several, without downloads', () => {
    const files = [file('one.go', 'go', 'package main\n\nfunc main() {}'), file('two.go', 'go', 'package main\n\nfunc main() {}'), file('add.go', 'go', 'package main\n\nfunc add() {}')];
    const [command] = toolchainOf('go')!.run(job(files, 'C:\\go\\bin\\go.exe'));
    expect(command).toMatchObject({ show: 'go run one.go add.go', env: { GOTOOLCHAIN: 'local', GOPROXY: 'off' }, fresh: true });
    expect(show('go', [files[2]], 'C:\\go\\bin\\go.exe')).toEqual([]); // no main yet
  });

  it('compiles Rust with the edition from Cargo.toml', () => {
    const main = file('src/main.rs', 'rust', 'fn main() {}');
    const [compile, start] = toolchainOf('rust')!.run(job([main, file('Cargo.toml', 'toml', '[package]\nname = "a"\nedition = "2024"')], 'C:\\r\\bin\\rustc.exe'));
    expect(compile).toMatchObject({ args: ['--edition', '2024', 'src/main.rs', '-o', 'C:\\out\\main.exe'], show: 'rustc src/main.rs -o main.exe' });
    expect(start).toMatchObject({ show: '.\\main.exe', fresh: true });
    expect(toolchainOf('rust')!.run(job([main], 'C:\\r\\bin\\rustc.exe'))[0].args).toContain('2021');
  });

  it('links with the downloaded Rust’s own linker, whichever gcc is on the PATH', () => {
    const args = (program: string) => toolchainOf('rust')!.run(job([file('main.rs', 'rust', 'fn main() {}')], program))[0].args.join(' ');
    expect(args(languagesFolder('rust', 'bin', 'rustc.exe'))).toContain('-C link-self-contained=yes -C link-arg=-Wl,--no-insert-timestamp main.rs');
    expect(args('C:\\r\\bin\\rustc.exe')).not.toContain('link'); // Microsoft's linker doesn't know these
  });

  it('turns on PHP’s usual extensions when it has no settings of its own', () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'php-test-'));
    try {
      const args = () => toolchainOf('php')!.run(job([file('main.php', 'php', '<?php echo mb_strlen("é");')], path.join(folder, 'php.exe')))[0].args;
      expect(args()).toEqual(['main.php']); // no extensions there
      mkdirSync(path.join(folder, 'ext'));
      for (const name of ['mbstring', 'snmp', 'curl']) writeFileSync(path.join(folder, 'ext', `php_${name}.dll`), '');
      expect(args()).toEqual(['-d', 'extension_dir=ext', '-d', 'extension=curl', '-d', 'extension=mbstring', 'main.php']);
      writeFileSync(path.join(folder, 'php.ini'), 'extension=mbstring');
      expect(args()).toEqual(['main.php']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('gives C# the namespaces of new projects, but not when the code names its own', () => {
    const temp = mkdtempSync(path.join(os.tmpdir(), 'csharp-test-'));
    try {
      const start = (code: string) => {
        const commands = toolchainOf('csharp')!.run({ ...job([file('Program.cs', 'csharp', code)], path.join(temp, 'dotnet.exe'), [10, 0]), temp });
        return { commands, usings: readFileSync(path.join(temp, 'usings.cs'), 'utf8'), settings: readFileSync(path.join(temp, 'Program.runtimeconfig.json'), 'utf8') };
      };
      const today = start('Console.WriteLine("hi");');
      expect(today.commands.map((x) => x.show)).toEqual(['csc Program.cs -out:Program.dll', 'dotnet Program.dll']);
      expect(today.commands[1].args).toEqual([path.join(temp, 'Program.dll')]);
      expect(today.usings).toContain('global using System.Linq;');
      expect(today.settings).toContain('"name":"Microsoft.NETCore.App","version":"10.0.0"');
      const older = start('using System;\nusing System.Windows.Forms;\nclass P { static void Main() {} }');
      expect(older.usings).toBe('');
      expect(older.settings).toContain('WindowsDesktop');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('says where a Roblox program runs instead', () => {
    expect(show('lua', [file('main.lua', 'lua', 'print("hi")')], 'C:\\l\\lua54.exe')).toEqual(['lua main.lua']);
    expect(() => show('lua', [file('main.lua', 'lua', 'local Players = game:GetService("Players")')], 'C:\\l\\lua54.exe')).toThrow(/Roblox Studio/);
  });

  it('seals TypeScript and SQL into the lesson’s folder', () => {
    const [ts] = toolchainOf('typescript')!.run(job([file('main.ts', 'typescript', 'alert(1)')], 'C:\\d\\deno.exe'));
    expect(ts.args.filter((a) => a.startsWith('--allow'))).toEqual(['--allow-read=.', '--allow-write=.']);
    expect(ts.args).toContain('--no-prompt');
    const [db] = toolchainOf('sql')!.run(job([file('main.sql', 'sql', 'SELECT 1;')], 'C:\\d\\deno.exe'));
    expect(db.args.filter((a) => a.startsWith('--allow'))).toEqual(['--allow-read=.']);
  });

  it('gives programs what they expect from Node and Bash', () => {
    const run = (language: string, name: string, version: [number, number]) => toolchainOf(language)!.run(job([file(name, language, 'x')], 'C:\\d\\deno.exe', version))[0];
    expect(run('javascript', 'main.js', [2, 9]).args).toContain('--ignore-env');
    expect(run('typescript', 'main.ts', [2, 9]).args.some((a) => a.startsWith('--preload='))).toBe(true);
    expect(run('typescript', 'main.ts', [2, 2]).args.filter((a) => /^--(?:ignore|preload)/.test(a))).toEqual([]); // Deno didn't have them yet
    expect(run('bash', 'main.sh', [5, 2]).env).toEqual({ USER: process.env.USERNAME ?? '' });
  });

  it('leaves Go’s tests out, which “go run” refuses', () => {
    const files = [file('main.go', 'go', 'package main\n\nfunc main() {}'), file('main_test.go', 'go', 'package main\n\nimport "testing"\n\nfunc TestA(t *testing.T) {}')];
    expect(show('go', files, 'C:\\go\\bin\\go.exe')).toEqual(['go run main.go']);
  });
});

// A mistake in each language: [file, code, what the check has to say about it].
const MISTAKES: Record<string, [name: string, code: string, says: RegExp][]> = {
  python: [
    ['main.py', 'x = 1\nif x == 1:\nprint("a")', /^main\.py line 3: expected an indented block/],
    ['a/b.py', 'print("a"', /^a\/b\.py line 1: '\(' was never closed/],
  ],
  typescript: [
    ['main.ts', 'const n: number = "a";', /^main\.ts line 1: Type 'string' is not assignable to type 'number'/],
    ['main.ts', 'const a = [1, 2;', /^main\.ts line 1: Expected ',', got ';'/],
  ],
  powershell: [['main.ps1', 'Write-Host "a"\nif ($x) {', /^main\.ps1 line 2: Missing closing '}'/]],
  bash: [['main.sh', 'if true; then\n  echo hi\n', /^main\.sh line \d: syntax error: unexpected end of file/]],
  c: [
    ['main.c', '#include <stdio.h>\nint main(void) {\n  printf("hi")\n  return 0;\n}', /^main\.c line 3: expected ‘?'?;/],
    ['main.cpp', '#include <iostream>\nint main() {\n  std::cout << name;\n}', /^main\.cpp line 3: 'name' was not declared/],
  ],
  java: [
    ['Main.java', 'public class Main {\n    public static void main(String[] args) {\n        int age = "25"\n    }\n}', /^Main\.java line 3: ';' expected/],
    ['Main.java', 'public class Main {\n    public static void main(String[] args) {\n        int age = "25";\n    }\n}', /^Main\.java line 3: incompatible types: String cannot be converted to int/],
  ],
  csharp: [
    ['Program.cs', 'Console.WriteLine("hi")\n', /^Program\.cs line 1: CS1002: ; expected/],
    ['Program.cs', 'using System;\nint age = "25";\nConsole.WriteLine(age);', /^Program\.cs line 2: CS0029: Cannot implicitly convert type 'string' to 'int'/],
  ],
  go: [
    ['main.go', 'package main\n\nimport "fmt"\n\nfunc main() {\n\tx := 1\n\tfmt.Println("hi")\n}', /^main\.go line 6: declared and not used: x/],
    ['main.go', 'package main\n\nimport "fmtt"\n\nfunc main() {\n\tfmtt.Println("hi")\n}', /^main\.go line 3: package fmtt is not in std$/],
  ],
  php: [['main.php', '<?php\n$a = 1\necho $a;', /^main\.php line 3: syntax error, unexpected token "echo"/]],
  ruby: [['main.rb', 'def hi\n  puts "a"\n', /^main\.rb line \d: .*`end`/]],
  lua: [['main.lua', 'local x = 1\nif x == 1\n  print(x)\nend', /^main\.lua line 3: 'then' expected near 'print'/]],
  rust: [
    ['main.rs', 'fn main() {\n    let x: i32 = "a";\n}', /^main\.rs line 2: mismatched types/],
    ['main.rs', 'fn main() {\n    let a = String::from("a");\n    let b = a;\n    println!("{a}{b}");\n}', /^main\.rs line 4: borrow of moved value: `a`/],
  ],
  kotlin: [['main.kt', 'fun main() {\n    val x: Int = "a"\n    prntln(x)\n}', /^main\.kt line 2: .*type mismatch/i]],
  r: [['main.R', 'x <- c(1, 2\nprint(x)', /^main\.R line 2: unexpected symbol/]],
  julia: [['main.jl', 'function hi()\n    println("a"\nend', /^main\.jl line \d: Expected/]],
  dart: [['main.dart', "void main() {\n  int x = 'a';\n  print(x);\n}", /^main\.dart line 2: A value of type 'String' can't be assigned to a variable of type 'int'/]],
};
// Correct programs, with things that tutorials use.
const CORRECT: Record<string, [name: string, code: string][]> = {
  python: [['main.py', 'import pygame  # not installed, which is for Run to say\nmatch 1:\n    case 1:\n        print("é")']],
  typescript: [
    ['main.ts', 'import { readFileSync } from "fs";\nfunction add(a, b) {\n  return a + b;\n}\nconst el = document.getElementById("x");\nel.textContent = String(add(1, 2)) + typeof readFileSync;'],
    ['main.ts', '/// <reference types="node" />\nconst args: string[] = process.argv.slice(2);\nlet t: NodeJS.Timeout = setTimeout(() => {}, 1);\nconst fs = require("fs");\nconsole.log(args, t, fs, Buffer.from("é"), __dirname);'],
    ['main.ts', 'class Animal {\n  speak(): void {}\n}\nclass Dog extends Animal {\n  speak(): void {\n    console.log("Woof");\n  }\n}\nnew Dog().speak();'],
    ['main.ts', '// The names that we got from\n// the server.\nfunction process(n: number): number {\n  return n; // it comes from\n  // the learner\n}\nlet timer: number = setTimeout(() => process(1), 1);\nclearTimeout(timer);'],
    ['main.ts', 'let t: number = setTimeout(() => {}, 1);\nconst text = "from here";\nconsole.log("from " + 5 % 2);'],
  ],
  sql: [['main.sql', 'CREATE DATABASE shop;\nUSE shop;\nCREATE TABLE t (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(9));\nINSERT INTO t (name) VALUES ("Ana");\nSELECT * FROM t;']],
  powershell: [['main.ps1', '$name = Read-Host "Your name"\nWrite-Host "Hi $name, café"']],
  bash: [
    ['main.sh', '#!/bin/bash\nread -p "Name: " name\n[[ $name == a* ]] && echo "Hi ${name^}"'],
    ['main.sh', 'shopt -s nullglob extglob\nif [[ $1 == +([0-9]) ]]; then ls !(*.txt); fi'],
  ],
  c: [
    ['main.c', '#include <stdio.h>\n#include <string.h>\nint main(void) {\n  int age = 25;\n  int *p = &age;\n  printf("%d %zu\\n", *p, sizeof age);\n}'],
    ['main.cpp', '#include <iostream>\n#include <vector>\n#include <format>\nint main() {\n  std::vector<int> v{1, 2};\n  std::cout << std::format("{}", v.size());\n}'],
  ],
  java: [
    ['Main.java', 'import java.util.Scanner;\nimport javax.swing.JOptionPane;\n\npublic class Main {\n    record Point(int x, int y) {}\n\n    public static void main(String[] args) {\n        Scanner scanner = new Scanner(System.in);\n        System.out.println("Hi é " + new Point(1, 2) + scanner.nextLine() + JOptionPane.class);\n    }\n}'],
    ['shop/Main.java', 'package shop;\n\nclass Main {\n    public static void main(String[] args) {}\n}'],
  ],
  csharp: [
    ['Program.cs', 'List<int> numbers = [1, 2, 3];\nstring? name = Console.ReadLine();\nConsole.WriteLine($"{name}: {numbers.Sum()}");'],
    ['Program.cs', 'using System;\nusing System.Windows.Forms;\n\nnamespace Game\n{\n    class Program\n    {\n        static void Main(string[] args)\n        {\n            MessageBox.Show("Hi");\n        }\n    }\n}'],
  ],
  go: [['main.go', 'package main\n\nimport (\n\t"fmt"\n\t"math/rand"\n)\n\nfunc main() {\n\tfor i := range 3 {\n\t\tfmt.Println("é", i, rand.Intn(10))\n\t}\n}']],
  php: [['index.php', '<!DOCTYPE html>\n<h1><?php echo strtoupper("é"); ?></h1>\n<?php foreach ([1, 2] as $n): ?>\n<p><?= $n ?></p>\n<?php endforeach; ?>']],
  ruby: [['main.rb', 'require "json"\nprint "Name: "\nname = gets&.chomp\nputs "Hi #{name} é"\n[1, 2].each { puts it }']],
  lua: [['main.lua', 'io.write("Name: ")\nlocal name = io.read()\nfor i = 1, 3 do print(i // 1, name) end']],
  rust: [['main.rs', 'use std::collections::HashMap;\nuse std::io;\n\nfn main() {\n    let unused = 1;\n    let mut line = String::new();\n    io::stdin().read_line(&mut line).expect("no line");\n    let map: HashMap<String, i32> = HashMap::from([(line, 1)]);\n    println!("{map:?} é");\n}']],
  kotlin: [['main.kt', 'import kotlinx.coroutines.*\n\ndata class Point(val x: Int)\n\nfun main() = runBlocking {\n    launch { delay(10) }\n    println("Hi é ${Point(1)} ${readlnOrNull()}")\n}']],
  r: [['main.R', 'name <- readline("Name: ")\nsquares <- sapply(1:3, \\(x) x^2) |> sum()\ncat("Hi é", name, squares, "\\n")']],
  julia: [['main.jl', 'struct Point\n    x::Int\nend\nprintln("Hi é ", Point(1), " ", [i^2 for i in 1:3])']],
  dart: [['main.dart', "import 'dart:io';\n\nvoid main() {\n  final name = stdin.readLineSync() ?? '';\n  print('Hi é $name');\n}"]],
};
// Programs with something that their language doesn't come with, which isn't a mistake in the lesson.
const OTHERS: Record<string, [name: string, code: string, says: RegExp]> = {
  typescript: ['main.ts', 'import chalk from "chalk";\nconsole.log(chalk.red("a"));', /needs chalk, which doesn’t come with TypeScript/],
  c: ['main.c', '#include <raylib.h>\nint main(void) { return 0; }', /needs raylib\.h, which doesn’t come with C\./],
  java: ['Main.java', 'import javafx.application.Application;\n\npublic class Main extends Application {}', /needs javafx\.application, which doesn’t come with Java/],
  csharp: ['Program.cs', 'using Newtonsoft.Json;\nConsole.WriteLine(JsonConvert.SerializeObject(1));', /needs Newtonsoft\.Json, which doesn’t come with C#/],
  go: ['main.go', 'package main\n\nimport "github.com/gin-gonic/gin"\n\nfunc main() {\n\tgin.Default()\n}', /needs github\.com\/gin-gonic\/gin, which doesn’t come with Go/],
  rust: ['main.rs', 'use rand::Rng;\n\nfn main() {\n    println!("{}", rand::thread_rng().gen_range(1..=100));\n}', /needs rand, which doesn’t come with Rust/],
  kotlin: ['main.kt', 'import io.ktor.server.application.*\n\nfun main() {}', /needs io\.ktor\.server\.application, which doesn’t come with Kotlin/],
  dart: ['main.dart', "import 'package:http/http.dart' as http;\n\nvoid main() => http.get(Uri());", /needs http, which doesn’t come with Dart/],
  lua: ['main.lua', 'local Players = game:GetService("Players")', /for Roblox/],
};

describe.each(TOOLCHAINS.map((t) => [t.id, t] as [string, Toolchain]))('checking %s', (id, chain) => {
  let found: Found | undefined;
  beforeAll(async () => {
    found = await findToolchain(chain, o);
    if (!found) console.log(`${id}: not on this PC, so its check wasn’t tested.`);
  }, 60_000);
  const languageOf = (name: string) => (name.endsWith('.cpp') ? 'cpp' : chain.languages[0]);

  it('finds mistakes, and says where', async (t) => {
    if (!found) return t.skip();
    for (const [name, code, says] of MISTAKES[id] ?? []) {
      const { problems } = await checkCode([file(name, languageOf(name), code)], o);
      expect(problems[0], code).toMatch(says);
    }
  }, 60_000);

  it('finds nothing in correct code', async (t) => {
    if (!found) return t.skip();
    for (const [name, code] of CORRECT[id] ?? []) {
      const check = await checkCode([file(name, languageOf(name), code)], o);
      expect(check, code).toEqual({ problems: [], doubts: [], notes: [], checked: [languageOf(name)], missing: [] });
    }
  }, 60_000);

  it('doesn’t call a missing library a mistake', async (t) => {
    if (!found || !OTHERS[id]) return t.skip();
    const [name, code, says] = OTHERS[id];
    const check = await checkCode([file(name, languageOf(name), code)], o);
    expect(check).toMatchObject({ problems: [], checked: [], missing: [] });
    expect(check.notes[0]).toMatch(says);
  }, 60_000);
});

describe('TypeScript as tutorials write it', () => {
  it('checks and runs with decorators, __dirname and process.env', async (ctx) => {
    const chain = toolchainOf('typescript')!;
    const found = await findToolchain(chain, o);
    if (!found || found.version[1] < 9) return ctx.skip();
    const code = `import path from 'path';
function Log(target: any, key: string, descriptor: PropertyDescriptor) { console.log(key); }
function Logger(text: string) { return function (constructor: Function) { console.log(text); }; }
@Logger('made')
class Person {
  @Log
  hi() { return path.basename(__dirname) + '/' + path.basename(__filename); }
}
console.log(new Person().hi(), process.env.LEARN_TO_CODE_PORT || 3000);`;
    const files = [file('src/main.ts', 'typescript', code)];
    expect(await checkWith(chain, found, files, o)).toEqual([]);
    const folder = mkdtempSync(path.join(os.tmpdir(), 'ltc-ts-'));
    try {
      mkdirSync(path.join(folder, 'src'));
      mkdirSync(path.join(folder, 'temp'));
      writeFileSync(path.join(folder, 'src', 'main.ts'), code);
      const work: Job = { ...found, files, folder, temp: path.join(folder, 'temp'), resources: RESOURCES };
      const said = await exec(work, chain.run(work)[0].args, { LEARN_TO_CODE_PORT: '5' });
      expect(said.stdout.split(/\r?\n/)).toEqual(['hi', 'made', 'src/main.ts 3000', '']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps the newer decorators, which get a context', async (ctx) => {
    const chain = toolchainOf('typescript')!;
    const found = await findToolchain(chain, o);
    if (!found) return ctx.skip();
    const code = 'function log(method: any, context: ClassMethodDecoratorContext) { console.log(context.name); return method; }\nclass A {\n  @log\n  hi() {}\n}\nnew A().hi();';
    expect(await checkWith(chain, found, [file('main.ts', 'typescript', code)], o)).toEqual([]);
  });
});

describe('what a check can’t tell', () => {
  it('keeps differences between databases apart from mistakes', async (t) => {
    if (!(await findToolchain(toolchainOf('sql')!, o))) return t.skip();
    const check = await checkCode([file('main.sql', 'sql', 'SELECT 1;\n\nSELECT YEAR("2026-01-01");')], o);
    expect(check).toMatchObject({ problems: [], checked: [], missing: [] });
    expect(check.doubts[0]).toMatch(/^main\.sql line 3: no such function: YEAR/);
  }, 30_000);

  it('doesn’t read TypeScript files from outside the lesson', async (t) => {
    const chain = toolchainOf('typescript')!;
    const found = await findToolchain(chain, o);
    if (!found) return t.skip();
    for (const line of ['import x from "C:/x.ts";', 'import "file:///C:/x.ts";', '/// <reference path="../x.ts" />', 'const a = await import("/x.ts");', 'import x from /* " */ "../x.ts";', 'import x from // a\n"../x.ts";', 'import x from\n// a\n"../x.ts";', 'import x from "./%2e%2e/x.ts";', 'import x fr\\u006fm "../x.ts";', 'import x from "\\x2e./x.ts";', 'import x from "./a b/%2e%2e/%2e%2e/x.ts";', '/// <reference preserve="true" path="../x.ts" />', '// @ts-types="../x.ts"\nimport { x } from "./a.js";', 'throw 1;\n//# sourceMappingURL=file://server/x.map'])
      await expect(checkWith(chain, found, [file('main.ts', 'typescript', line)], o), line).rejects.toThrow(CannotCheck);
    for (const line of ['export { x } from "../x.ts";', '// @ts-self-types="../x.ts"\nexport const x = 1;'])
      await expect(checkWith(chain, found, [file('main.ts', 'typescript', 'import { x } from "./a.js";'), file('a.js', 'javascript', line)], o), line).rejects.toThrow(CannotCheck);
  }, 30_000);

  it('checks TypeScript without the lesson’s own settings, which can name other folders', async (t) => {
    if (!(await findToolchain(toolchainOf('typescript')!, o))) return t.skip();
    const settings = '{ "imports": { "#a": "../a.json" }, "compilerOptions": { "strict": true, "noImplicitAny": true } }';
    const files = ['package.json', 'tsconfig.json', 'src/tsconfig.base.json'].map((name) => file(name, 'json', settings));
    expect(await checkCode([file('main.ts', 'typescript', 'function add(a, b) {\n  return a + b;\n}\nadd(1, 2);'), ...files], o)).toMatchObject({ problems: [], checked: ['typescript'] });
    const uses = 'import own from "./package.json" with { type: "json" };\nconsole.log(own.name);\nconst n: number = "a";';
    expect((await checkCode([file('main.ts', 'typescript', uses), ...files], o)).problems).toEqual([expect.stringMatching(/^main\.ts line 3: /)]);
  }, 30_000);

  it('leaves nothing in the temporary folder', async (t) => {
    const chain = toolchainOf('python')!;
    if (!(await findToolchain(chain, o))) return t.skip();
    const before = readdirSync(os.tmpdir()).filter((n) => n.startsWith('learn-to-code-'));
    await checkCode([file('main.py', 'python', 'x = 1')], o);
    expect(readdirSync(os.tmpdir()).filter((n) => n.startsWith('learn-to-code-') && !before.includes(n))).toEqual([]);
  }, 30_000);
});

describe('looking on any PC', () => {
  it('goes on when a folder can’t be read', () => {
    expect(inFolders(__filename, /./, 'a.exe')).toEqual([]);
    expect(inFolders('C:\\gone', /./, 'a.exe')).toEqual([]);
  });

  it('knows the lesson’s files in a folder with a % in its name', () => {
    const own = { ...job([file('src/a.py', 'python', '')], 'C:\\p\\python.exe'), folder: 'C:\\Users\\100%\\Temp\\x-1' };
    expect(ownFile('C:\\Users\\100%\\Temp\\x-1\\src\\a.py', own)).toBe('src/a.py');
    expect(ownFile('file:///C:/Users/100%25/Temp/x-1/src/a.py', own)).toBe('src/a.py');
    expect(ownFile('C:\\Users\\other\\src\\a.py', own)).toBeUndefined();
  });
});

describe('a language that needs another one', () => {
  it('gets both downloads, or only its own when the other one is there', async () => {
    const steps = async () => (await downloadsFor(toolchainOf('kotlin')!, o)).map((d) => d.step);
    expect(await steps()).toEqual((await findToolchain(toolchainOf('java')!, o)) ? ['kotlin'] : ['java', 'kotlin']);
    expect((await downloadsFor(toolchainOf('java')!, o)).map((d) => d.step)).toEqual(['java']);
    expect(await downloadsFor(toolchainOf('python')!, o)).toEqual([]);
  }, 60_000);
});

describe('a program that the learner picks', () => {
  it('is refused without starting it when its name isn’t the language’s', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'pick-test-'));
    try {
      const setup = path.join(dir, 'setup.exe');
      writeFileSync(setup, 'not a program');
      expect(await tryProgram(toolchainOf('c')!, setup, o)).toBe('Choose gcc.exe, not setup.exe.');
      const fake = path.join(dir, 'gcc.exe');
      writeFileSync(fake, 'not a program');
      expect(await tryProgram(toolchainOf('c')!, fake, o)).toMatch(/^gcc\.exe didn’t start/);
      expect(existsSync(fake)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('can have the name that each language asks for, in small or capital letters', async () => {
    for (const t of TOOLCHAINS) for (const name of t.programs) expect(await tryProgram(t, `C:\\gone\\${name.toUpperCase()}`, o), name).not.toMatch(/^Choose/);
  }, 60_000);

  it('comes before the ones that are found by themselves', async (t) => {
    const chain = toolchainOf('python')!;
    const found = await findToolchain(chain, o);
    const other = chain.look({}).find((p) => p && existsSync(p) && p !== found?.program && !/WindowsApps/i.test(p));
    if (!found || !other) return t.skip();
    expect((await findToolchain(chain, { ...o, languagePaths: () => ({ python: other }) }))?.program).toBe(other);
    expect((await findToolchain(chain, { ...o, languagePaths: () => ({ python: 'C:\\gone\\python.exe' }) }))?.program).toBe(found.program);
  }, 60_000);
});
