import { describe, expect, it } from 'vitest';
import type { VerifyResult } from '../src/claude/prompts';
import { codeNames, scoreProject, spokenText } from '../src/confidence';
import { lintLesson } from '../src/lint';
import { normalizeFiles } from '../src/pipeline/assemble';
import { packagesNote, speechHint, videoLanguages } from '../src/pipeline/languages';

/** Makes what the check call says about a video. */
const verdict = (over: Partial<VerifyResult>): VerifyResult => ({ kind: 'type-along', showsCode: true, languages: [], needsBuildTools: false, frameworks: [], packages: [], reason: 'It’s about cooking.', projects: [], ...over });

describe('what a video’s languages mean for its lesson', () => {
  it('takes any language, and leaves data formats out when there is one', () => {
    expect(videoLanguages(verdict({ languages: ['Python'] }))).toEqual(['python']);
    expect(videoLanguages(verdict({ languages: ['C++', 'cpp', 'C'] }))).toEqual(['cpp', 'c']);
    expect(videoLanguages(verdict({ languages: ['JavaScript', 'HTML', 'CSS', 'JSON'] }))).toEqual(['javascript', 'html', 'css']);
    expect(videoLanguages(verdict({ kind: 'concepts', languages: ['JSON'] }))).toEqual(['json']);
    expect(videoLanguages(verdict({ languages: ['Gleam'] }))).toEqual(['Gleam']);
    expect(videoLanguages(verdict({ languages: ['Python', 'Batch'] }))).toEqual(['python']);
  });

  it('refuses videos that can’t become a lesson, and says why', () => {
    expect(() => videoLanguages(verdict({ kind: 'neither' }))).toThrow('This doesn’t look like a coding tutorial. It’s about cooking.');
    expect(() => videoLanguages(verdict({ languages: ['JavaScript'], needsBuildTools: true, frameworks: ['React', 'Vite'] }))).toThrow('This tutorial needs React and Vite. Lessons can’t use frameworks, game engines or build tools yet.');
    expect(() => videoLanguages(verdict({ languages: ['C#'], needsBuildTools: true }))).toThrow('needs more than a programming language');
    expect(() => videoLanguages(verdict({ kind: 'concepts', languages: [] }))).toThrow('I couldn’t find a programming language in this video.');
    for (const l of ['Batch', 'batch scripting', 'Windows Batch', 'VBScript']) expect(() => videoLanguages(verdict({ languages: [l] }))).toThrow(`This tutorial is about ${l}. Windows runs such files`);
  });

  it('names the packages a program needs, but not a web page’s', () => {
    expect(packagesNote(['pygame'], 'python')).toEqual(['The program uses pygame, which doesn’t come with Python. Install it before you run the finished program.']);
    expect(packagesNote(['NumPy', 'pandas', 'NumPy', ' '], 'python')[0]).toMatch(/^The program uses NumPy and pandas, which don’t come with Python\. Install them/);
    expect(packagesNote(['jQuery'], 'javascript')).toEqual([]);
    expect(packagesNote([], 'python')).toEqual([]);
  });

  it('names files so that a lesson can have them, and knows their language', () => {
    const files = (...list: [string, string][]) => normalizeFiles(list.map(([path, language]) => ({ path, language, content: 'x' }))).map((f) => `${f.path} ${f.language}`);
    expect(files(['guess the number.py', 'Python 3'])).toEqual(['guess_the_number.py python']);
    expect(files(['src/player.h', 'C++'], ['main.cpp', 'c++'])).toEqual(['src/player.h cpp', 'main.cpp cpp']);
    expect(files(['hello', 'Bash'])).toEqual(['hello.sh bash']);
    expect(files(['hello.gleam', 'Gleam'])).toEqual(['hello.gleam.txt Gleam']);
    expect(files(['index.php', 'HTML'], ['words.txt', 'python'])).toEqual(['index.php php', 'words.txt text']);
    // Files about running the project are left out, unless there's nothing else.
    expect(files(['Program.cs', 'C#'], ['Game.csproj', 'XML'], ['Dockerfile', 'Docker'], ['requirements.txt', 'text'], ['.vscode/settings.json', 'JSON'], ['go.mod', 'Go'])).toEqual(['Program.cs csharp']);
    expect(files(['requirements.txt', 'text'])).toEqual(['requirements.txt text']);
    expect(files(['index.php', 'PHP'], ['.htaccess', 'Apache'])).toEqual(['index.php php']);
    expect(files(['.bashrc', 'Bash'])).toEqual(['bashrc.sh bash']);
    expect(files(['Main.java', 'Java'], ['Package.java', 'Java'], ['pom.xml', 'XML'], ['cargo.rs', 'Rust'], ['Cargo.toml', 'TOML'])).toEqual(['Main.java java', 'Package.java java', 'cargo.rs rust']);
    expect(files(['run.bat', 'Batch'])).toEqual(['run.bat.txt Batch']); // opens as text
    expect(() => files(['../main.py', 'Python'])).toThrow('unsafe file name');
    expect(files(['Café menu.css', 'CSS'], ['über.html', 'HTML'])).toEqual(['Cafe_menu.css css', 'uber.html html']);
    const pages = files(['главная.html', 'HTML'], ['контакты.html', 'HTML'], ['главная.html', 'HTML']); // the last one is there twice
    expect(pages).toHaveLength(2);
    expect(pages.join()).toMatch(/^_\w{1,3}\.html html,_\w{1,3}\.html html$/);
  });

  it('tells Whisper which language to expect', () => {
    expect(speechHint('Python Full Course for Beginners', '')).toBe('A coding tutorial: Python.');
    expect(speechHint('Learn C in 4 hours!', '')).toBe('A coding tutorial: C.');
    expect(speechHint('C++ vs C#', '')).toBe('A coding tutorial: C++.');
    expect(speechHint('Build this STOPWATCH with JavaScript!', 'Python playlist')).toMatch(/^A coding tutorial: HTML, CSS and JavaScript\. const/);
    expect(speechHint('Pointers are easy!', '#c #programming\nMy C programming course')).toBe('A coding tutorial: C.');
    expect(speechHint('Let’s build a game', 'Go to my website for more. Swift delivery!')).toBe('A coding tutorial.');
    expect(speechHint('Golang in 100 seconds', '')).toBe('A coding tutorial: Go.');
  });

  it('doesn’t expect keywords to be said, in any language', () => {
    expect(codeNames('def guess(low_num):\n    return None', 'python')).toEqual(['guess', 'low_num']);
    expect(codeNames('#include <stdio.h>\nint main() {\n    printf("%d", age);\n}', 'c')).toEqual(['age']);
    expect(codeNames('System.out.println(total);', 'java')).toEqual(['System', 'out', 'total']);
  });

  it('says which code nothing checked', () => {
    const steps = [{ id: 1, type: 'new_file' as const, file: 'main.hs', code: 'main = print 1', explanation: '' }];
    const lint = lintLesson(steps, [{ path: 'main.hs', language: 'haskell' }], { 'main.hs': 'main = print 1\n' });
    expect(lint).toEqual({ passed: true, problems: [], notes: [], unchecked: ['haskell'] });
    const files = [{ path: 'main.hs', language: 'haskell', lines: ['main = print 1'] }];
    expect(scoreProject({ files, steps, spoken: spokenText('main'), checksPassed: true, unchecked: lint.unchecked }).confidence.unchecked).toEqual(['haskell']);
    const json = lintLesson([{ id: 1, type: 'new_file', file: 'a.json', code: '{"a": }', explanation: '' }], [{ path: 'a.json', language: 'json' }], { 'a.json': '{"a": }\n' });
    expect(json.unchecked).toEqual([]);
    expect(json.problems[0]).toMatch(/^a\.json: /);
  });
});
