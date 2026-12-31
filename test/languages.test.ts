import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FILE_ENDINGS, LANGUAGE_TABLE, languageId, languageInfo, languageName, lessonLanguages } from '../shared/languages';
import { SAFE_PATH } from '../shared/lesson';

const ids = LANGUAGE_TABLE.map((l) => l.id);

describe('the table of languages', () => {
  it('has complete rows, and no name twice', () => {
    for (const l of LANGUAGE_TABLE) {
      expect(l.id).toMatch(/^[a-z]+$/);
      expect(l.name).toBeTruthy();
      expect(l.files.length).toBeGreaterThan(0);
      for (const ending of l.files) expect(ending).toMatch(/^[a-z0-9]+$/);
      for (const alias of l.aliases ?? []) expect(alias).toBe(alias.trim().toLowerCase());
    }
    const names = LANGUAGE_TABLE.flatMap((l) => [...new Set([l.id, l.name.toLowerCase(), ...(l.aliases ?? [])])]);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('has a credit for every logo, and a logo for every language except those shown as text', () => {
    const logos = readdirSync('webview/src/logos').map((f) => f.replace(/\.svg$/, ''));
    expect(ids.filter((id) => !logos.includes(id))).toEqual(['swift', 'perl', 'matlab', 'visualbasic', 'text']);
    const credits = readFileSync('resources/logo-credits.md', 'utf8');
    const listed = [...credits.matchAll(/^\| ([a-z]+) \|/gm)].map((m) => m[1]);
    const material = /^arduino, .*$/m.exec(credits)![0].split(', ');
    expect([...listed, ...material].sort()).toEqual([...logos].sort());
    for (const logo of logos) {
      expect(ids).toContain(logo);
      expect(readFileSync(`webview/src/logos/${logo}.svg`, 'utf8')).not.toMatch(/<script|<foreignObject|https?:(?!\/\/www\.w3\.org)/);
    }
  });

  it('knows a language by its other names, with a version, and with words around it', () => {
    const known = { 'C++': 'cpp', cpp: 'cpp', 'c++20': 'cpp', 'C# 12': 'csharp', JS: 'javascript', es6: 'javascript', HTML5: 'html', css3: 'css', 'Python 3.14': 'python', python3: 'python', 'C programming': 'c', C99: 'c', golang: 'go', 'Go programming language': 'go', 'shell scripting': 'bash', MySQL: 'sql', Delphi: 'pascal', 'VB.NET': 'visualbasic', 'Objective-C': 'objectivec', ' Java ': 'java', scss: 'sass' };
    expect(Object.fromEntries(Object.keys(known).map((name) => [name, languageId(name)]))).toEqual(known);
    expect(languageName('csharp')).toBe('C#');
  });

  it('knows the ways Claude writes a language with more than its name', () => {
    const known = { 'C/C++': 'cpp', 'C++17': 'cpp', 'Bash/Shell': 'bash', 'HTML5/CSS3': 'html', 'Node.js': 'javascript', 'JavaScript (ES6+)': 'javascript', 'JavaScript ES6': 'javascript', 'Python 3.12+': 'python', 'Python 3.x': 'python', 'Java 17+': 'java', 'C-sharp': 'csharp', 'Go lang': 'go', 'SQL (MySQL)': 'sql', 'PL/SQL': 'sql', 'Microsoft SQL Server': 'sql', 'SQL Server 2022': 'sql', 'PowerShell Core': 'powershell', 'PowerShell 7.4': 'powershell', 'Assembly (x86)': 'assembly' };
    expect(Object.fromEntries(Object.keys(known).map((name) => [name, languageId(name)]))).toEqual(known);
    for (const name of ['Vue/React', '/', '(C)', '', 'Es5000x']) expect(languageInfo(name), name).toBeUndefined();
  });

  it('keeps the name of a language it doesn’t have', () => {
    expect(languageInfo('Gleam')).toBeUndefined();
    expect(languageId('  Gleam\n ')).toBe('Gleam');
    expect(languageName('Gleam')).toBe('Gleam');
    expect(languageId('x'.repeat(90))).toHaveLength(40);
  });

  it('never allows a Windows program among a lesson’s files', () => {
    for (const ending of 'exe com bat cmd vbs vbe wsf wsh jse hta msi msc scr pif lnk reg jar cpl dll inf url chm application'.split(' ')) {
      expect(FILE_ENDINGS).not.toContain(ending);
      expect(SAFE_PATH.test(`run.${ending}`)).toBe(false);
    }
    for (const file of ['main.py', 'src/Program.cs', 'hello-world.rs', 'data.csv', 'notes.txt', 'config.json', 'index.html', 'js/app.mjs']) expect(SAFE_PATH.test(file)).toBe(true);
    for (const file of ['../main.py', '/main.py', 'C:/main.py', '.vscode/tasks.json', '.bashrc', 'con.py', 'main.py.exe', 'main', 'a b.py', 'main.py ']) expect(SAFE_PATH.test(file)).toBe(false);
  });

  it('lists a lesson’s languages with the main one first', () => {
    const lesson = (...languages: string[][]) => lessonLanguages({ projects: languages.map((l) => ({ languages: l })) });
    expect(lesson(['html', 'css', 'javascript'])).toEqual(['javascript', 'css', 'html']);
    expect(lesson(['html', 'css'])).toEqual(['css', 'html']);
    expect(lesson(['json', 'python', 'text'])).toEqual(['python', 'json', 'text']);
    expect(lesson(['c'], ['cpp', 'c'])).toEqual(['c', 'cpp']);
    expect(lesson(['html', 'Gleam'])).toEqual(['Gleam', 'html']);
  });
});
