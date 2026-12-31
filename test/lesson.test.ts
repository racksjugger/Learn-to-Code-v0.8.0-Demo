import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LessonFileError, parseLessonText, readLesson, SAFE_PATH, sourceKey } from '../shared/lesson';
import { replay } from '../shared/replay';
import { parseVideoId } from '../shared/videoId';
import { firstVisibleStep, mainHtmlFile, pagePrints, pageShowsSomething } from '../shared/visible';
import { lintLesson } from '../src/lint';
import { normalizeFiles } from '../src/pipeline/assemble';
import concepts from '../fixtures/lessons/sample-concepts.json';
import sample from '../fixtures/lessons/sample-todo.json';

/** Returns the LessonFileError thrown by `fn`, or fails the test. */
function fileError(fn: () => unknown): LessonFileError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LessonFileError);
    return e as LessonFileError;
  }
  throw new Error('expected a LessonFileError');
}

describe('lesson format 4 and migration', () => {
  it('migrates a version-1 lesson into one project, dropping Claude’s self-rating', () => {
    const lesson = readLesson(sample);
    expect([lesson.schemaVersion, lesson.kind]).toEqual([4, 'type-along']);
    expect(lesson.source).toEqual({ kind: 'sample', name: 'sample-todo' });
    expect(sourceKey(lesson.source)).toBe('sample-sample-todo');
    expect(lesson.projects).toHaveLength(1);
    const project = lesson.projects[0];
    expect(project).toMatchObject({ id: 'p1', folder: '', title: 'To-Do List (sample)' });
    expect(project.confidence).toMatchObject({ method: 'estimate', overall: 95, captionNames: 95, checksPassed: true }); // v1 coverage, not the v1 score of 94
    expect(project.steps.every((s) => !('confidence' in s))).toBe(true);
    expect(project.build.attempts).toHaveLength(1);
    // A migrated lesson is valid format 4, so it reads again unchanged.
    expect(readLesson(JSON.parse(JSON.stringify(lesson)))).toEqual(lesson);
  });

  it('keeps Claude’s reason as a note only for steps v1 marked as low confidence', () => {
    const v1 = structuredClone(sample) as typeof sample & { steps: Record<string, unknown>[] };
    Object.assign(v1.steps[2], { confidence: 40, confidenceReason: 'id not said aloud' });
    Object.assign(v1.steps[3], { confidence: 90, confidenceReason: 'clearly said' });
    const steps = readLesson(v1).projects[0].steps;
    expect(steps[2].note).toBe('id not said aloud');
    expect(steps[3].note).toBeUndefined();
  });

  it('turns a v1 YouTube lesson into a YouTube source keyed by video ID', () => {
    const v1 = { ...structuredClone(sample), videoId: 'z0E22a4tR2A', url: 'https://www.youtube.com/watch?v=z0E22a4tR2A' };
    const lesson = readLesson(v1);
    expect(lesson.id).toBe('z0E22a4tR2A');
    expect(lesson.source).toEqual({ kind: 'youtube', videoId: 'z0E22a4tR2A', url: v1.url });
  });

  it('runs the opening checks in order', () => {
    expect(fileError(() => parseLessonText('not json')).message).toBe('This isn’t a Learn to Code lesson.');
    expect(fileError(() => parseLessonText('{"name":"my-package","version":"1.0.0"}')).problem).toBe('foreign');
    const newer = fileError(() => readLesson({ ...sample, schemaVersion: 5 }));
    expect([newer.problem, newer.message]).toEqual(['newer', 'This lesson was made by a newer version of Learn to Code.']);
    const damaged = fileError(() => readLesson({ ...sample, steps: 'oops' }));
    expect([damaged.problem, damaged.message]).toEqual(['damaged', 'This lesson file is damaged.']);
    expect(damaged.details).toMatch(/steps/);
    const broken = structuredClone(sample);
    broken.steps[4] = { ...broken.steps[4], type: 'add', anchor: { afterLine: 999 } } as (typeof broken.steps)[number];
    expect(fileError(() => readLesson(broken)).message).toBe(`This lesson file is damaged at step ${broken.steps[4].id}.`);
  });

  it('reads a format-2 lesson as a type-along lesson', () => {
    const lesson = readLesson(sample);
    const { kind: _kind, ...v2 } = { ...structuredClone(lesson), schemaVersion: 2 };
    expect(readLesson(v2)).toEqual(lesson);
  });

  it('reads a format-3 lesson, and in format 4 a lesson in any language', () => {
    const lesson = readLesson(sample);
    expect(readLesson({ ...structuredClone(lesson), schemaVersion: 3 })).toEqual(lesson);

    /** Returns a lesson with one file in one language. */
    const inLanguage = (language: string, file: string) => {
      const copy = structuredClone(lesson) as any;
      Object.assign(copy.projects[0], { languages: [language], files: [{ path: file, language }], steps: [{ id: 1, type: 'new_file', file, code: 'x', explanation: '' }], finalProject: { [file]: 'x\n' } });
      return copy;
    };
    expect(readLesson(inLanguage('python', 'main.py')).projects[0].files).toEqual([{ path: 'main.py', language: 'python' }]);
    expect(readLesson(inLanguage('Gleam', 'main.gleam.txt')).projects[0].languages).toEqual(['Gleam']);
    for (const [language, file] of [['python', 'main.exe'], ['', 'main.py'], ['a\nb', 'main.py'], ['x'.repeat(41), 'main.py']]) expect(fileError(() => readLesson(inLanguage(language, file))).problem).toBe('damaged');
  });

  it('keeps a lesson request and the code it filled in, and checks that code too', () => {
    const requested = structuredClone(readLesson(sample)) as any;
    requested.request = 'skip the css';
    const project = requested.projects[0];
    project.requestNote = 'I skipped the CSS.';
    const at = project.steps.findIndex((s: { file?: string; type: string }) => s.file === 'style.css' && s.type === 'new_file');
    const [first] = project.steps.splice(at, 1);
    project.steps[at].given = [{ type: 'new_file', file: 'style.css', code: first.code }];
    const read = readLesson(JSON.parse(JSON.stringify(requested)));
    expect(read).toMatchObject({ request: 'skip the css', projects: [{ requestNote: 'I skipped the CSS.' }] });
    expect(`${replay(read.projects[0].steps).get('style.css')!.join('\n')}\n`).toBe(read.projects[0].finalProject['style.css']);
    project.steps[at].given = [{ type: 'add', file: 'style.css', code: first.code }]; // there's no such file yet
    expect(fileError(() => readLesson(requested)).message).toBe(`This lesson file is damaged at step ${project.steps[at].id}.`);
    project.steps[at].given = [{ type: 'new_file', file: '../style.css', code: first.code }];
    expect(fileError(() => readLesson(requested)).problem).toBe('damaged');
  });

  it('rejects unsafe file paths and folder names', () => {
    const lesson = readLesson(sample);
    expect(fileError(() => readLesson({ ...lesson, projects: [{ ...lesson.projects[0], folder: '..' }] })).problem).toBe('damaged');
    expect(fileError(() => readLesson({ ...lesson, projects: [{ ...lesson.projects[0], folder: 'CON' }] })).problem).toBe('damaged');
    const files = [{ path: '.learn-to-code/lesson.json', language: 'javascript' }];
    expect(fileError(() => readLesson({ ...lesson, projects: [{ ...lesson.projects[0], files }] })).problem).toBe('damaged');
    expect(fileError(() => readLesson({ ...lesson, projects: [{ ...lesson.projects[0], id: 'constructor' }] })).problem).toBe('damaged');
  });

  it('rejects files that can’t be saved or typed into, and steps with the same number', () => {
    const { projects, ...lesson } = readLesson(sample);
    const [project] = projects;
    const [first, ...others] = project.steps;
    const last = others[others.length - 1].id;
    const code = { id: last + 1, type: 'new_file', code: 'a {}', explanation: '' };
    const css = { path: 'css/Style.css', language: 'css' };
    const reasons: [string, object][] = [
      [`Two steps have the number ${last}.`, { steps: [{ ...first, id: last }, ...others] }],
      ['The files “css/Style.css” and “css/style.css” can’t both be in one folder.', { files: [...project.files, css, { ...css, path: 'css/style.css' }] }],
      [`Step ${last + 1} has code for “css/style.css”, which isn’t in the lesson’s list of files.`, { files: [...project.files, css], steps: [...project.steps, { ...code, file: 'css/style.css' }] }],
      [`Step ${last + 1} has code for a file, which isn’t in the lesson’s list of files.`, { steps: [...project.steps, code] }],
      [`Step ${last + 1} has code for “more.css”, which isn’t in the lesson’s list of files.`, { steps: [...project.steps, { id: last + 1, type: 'explain', explanation: '', given: [{ type: 'new_file', file: 'more.css', code: '' }] }] }],
    ];
    for (const [reason, change] of reasons) expect(fileError(() => readLesson({ ...lesson, projects: [{ ...project, ...change }] })).details).toBe(reason);
  });

  it('refuses a file made to use up the memory, and lists only the first problems of another', () => {
    const { projects, ...lesson } = readLesson(sample);
    const files = (n: number) => ({ ...lesson, projects: [{ ...projects[0], files: Array(n).fill(1) }] });
    expect(fileError(() => readLesson(files(200_000))).details).toBe('It has far more in it than a lesson can have.');
    expect(fileError(() => readLesson(files(500))).details!.split('\n')).toHaveLength(2 * 20);
    expect(fileError(() => readLesson({ ...lesson, projects: Array(300).fill(projects[0]) })).problem).toBe('damaged');
  });

  it('reads code with Windows line endings as the editor does', () => {
    const lesson = readLesson(sample);
    const [project] = lesson.projects;
    const windows = JSON.parse(JSON.stringify(lesson).replace(/\\n/g, '\\r\\n'));
    expect(windows.projects[0].finalProject['index.html']).toContain('\r\n');
    const read = readLesson(windows).projects[0];
    expect(read.finalProject).toEqual(project.finalProject);
    expect(read.steps.map((s) => s.code)).toEqual(project.steps.map((s) => s.code));
    const v1 = JSON.parse(JSON.stringify(sample).replace(/\\n/g, '\\r\\n'));
    expect(readLesson(v1).projects[0].finalProject).toEqual(project.finalProject);
  });

  it.each(['app.exe', 'run.bat', 'page.hta', 'index.html.lnk', 'desktop.ini', '../a.html', 'a/../b.html', '/a.html', 'C:/a.html', 'a\\b.html', '.vscode/a.js', '.html', 'a..html', 'a .html', 'a.html/', 'a.html ', 'con.html', 'css/NUL.css', 'aux/a.css'])(
    'keeps a lesson from making “%s”',
    (file) => expect(SAFE_PATH.test(file)).toBe(false),
  );

  it.each(['index.html', 'css/style.css', 'js/app.min.js', 'my-page.HTM', 'a/b/c.mjs', 'console.js', 'null/x.css', 'data.json', 'src/main.py'])('lets a lesson make “%s”', (file) => expect(SAFE_PATH.test(file)).toBe(true));

  it('opens only web pages as pages, whatever else a lesson calls one', () => {
    const script = { path: 'index.js', language: 'html' as const };
    expect(mainHtmlFile([script])).toBeUndefined();
    expect(mainHtmlFile([script, { path: 'about.html' }, { path: 'index.html' }])).toBe('index.html');
  });

  it('leaves files that a lesson can’t have out of what Claude wrote', () => {
    const file = (path: string) => ({ path, language: 'javascript' as const, content: 'let a;' });
    expect(normalizeFiles([file('./js\\app.js'), file('data.json'), file('README.md'), file('package.json'), file('.gitignore')]).map((f) => f.path)).toEqual(['js/app.js', 'data.json']);
    expect(() => normalizeFiles([file('../app.js')])).toThrow('unsafe file name');
  });
});

describe('concept lessons', () => {
  it('reads the sample concept lesson: topics, learn cards, questions and an example that rebuilds its files', () => {
    const lesson = readLesson(concepts);
    expect(lesson.kind).toBe('concepts');
    const project = lesson.projects[0];
    const questions = project.steps.filter((s) => s.type === 'question');
    expect(questions).toHaveLength(10);
    expect(questions.every((s) => s.question && s.topic)).toBe(true);
    expect(new Set(questions.map((s) => s.question!.kind))).toEqual(new Set(['choice', 'short']));
    // Question and learn steps don't touch the files, so the code steps alone rebuild the example.
    const rebuilt = replay(project.steps);
    for (const [file, content] of Object.entries(project.finalProject)) expect(`${rebuilt.get(file)!.join('\n')}\n`).toBe(content);
    expect(lintLesson(project.steps, project.files, project.finalProject)).toMatchObject({ passed: true, problems: [] });
    expect(firstVisibleStep(project.files, project.steps)).toBe(project.firstVisibleStep);
  });

  it('rejects broken questions and topics', () => {
    /** Returns the error details after changing one step of the sample concept lesson. */
    const broken = (id: number, change: (step: Record<string, any>) => void) => {
      const copy = structuredClone(concepts) as any;
      change(copy.projects[0].steps.find((s: { id: number }) => s.id === id));
      const error = fileError(() => readLesson(copy));
      expect(error.problem).toBe('damaged');
      return error.details;
    };
    expect(broken(9, (s) => (s.question.answer = 4))).toMatch(/isn’t one of its options/);
    expect(broken(9, (s) => (s.question.options[2].text = s.question.options[0].text))).toMatch(/repeats an option/);
    expect(broken(10, (s) => delete s.question)).toMatch(/without a question/);
    expect(broken(11, (s) => (s.topic = 9))).toMatch(/topic 9/);
    expect(broken(10, (s) => (s.question.accepted = []))).toMatch(/accepted/);
  });
});

describe('YouTube links as people paste them', () => {
  const id = 'dQw4w9WgXcQ';
  it.each([
    `https://www.youtube.com/watch/?v=${id}`,
    `HTTPS://WWW.YouTube.com/watch?app=desktop&v=${id}&list=PL1&t=90s`,
    `https://www.youtube.com/watch?v=${id}?t=30`,
    `https://youtu.be/${id}&t=30`,
    `https://youtu.be/${id}?si=AbCd_12-34`,
    `https://gaming.youtube.com/watch?v=${id}`,
    `Learn CSS (https://www.youtube.com/watch?v=${id}).`,
    `<https://youtu.be/${id}>`,
    `\u200bhttps://youtube.com/shorts/${id}\u200b`,
    `https://www.youtube.com/live/${id}?feature=share`,
    `https://www.youtube.com/attribution_link?a=x&u=%2Fwatch%3Fv%3D${id}%26feature%3Dshare`,
  ])('reads “%s”', (link) => expect(parseVideoId(link)).toBe(id));

  it.each([
    'https://www.youtube.com/embed/videoseries?list=PL1',
    'https://www.youtube.com/embed/live_stream?channel=UC1',
    'https://www.youtube.com/playlist?list=PL1234567890A',
    'https://www.youtube.com/@BroCodeChannel',
    `https://notyoutube.com/watch?v=${id}`,
    `https://youtube.com.example.com/watch?v=${id}`,
    `https://youtu.be/${id}x`,
  ])('refuses “%s”', (link) => expect(parseVideoId(link)).toBeNull());

  it('doesn’t take long, whatever a lesson file has for a link', () => {
    const start = performance.now();
    expect(parseVideoId('youtube.com/'.repeat(400_000))).toBeNull();
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('first visible step', () => {
  it('needs text or a visible element in the body', () => {
    expect(pageShowsSomething('<!DOCTYPE html>\n<html>\n<head>\n<title>Hi</title>\n</head>\n<body>\n</body>\n</html>')).toBe(false);
    expect(pageShowsSomething('<body>\n  <h1')).toBe(false); // a tag still being typed
    expect(pageShowsSomething('<body><div id="a"></div><script>x()</script></body>')).toBe(false);
    expect(pageShowsSomething('<body><h1>Stopwatch</h1></body>')).toBe(true);
    expect(pageShowsSomething('<body><button id="b"></button></body>')).toBe(true);
    expect(pageShowsSomething('<body><input type="hidden" name="x"></body>')).toBe(false);
    expect(pageShowsSomething('<body><audio controls src="a.mp3"></audio></body>')).toBe(true);
    expect(pageShowsSomething('<body><audio src="a.mp3"></audio></body>')).toBe(false);
  });

  it('finds the step that first shows something in the sample lesson', () => {
    const project = readLesson(sample).projects[0];
    const id = firstVisibleStep(project.files, project.steps);
    expect(id).toBe(project.firstVisibleStep);
    expect(project.steps.find((s) => s.id === id)?.code).toMatch(/<h1>|<input|<button/);
  });

  it('counts what the page prints to the console too', () => {
    /** Says whether index.html prints, given its lines and those of js/app.js. */
    const prints = (html: string, js = '') => pagePrints('index.html', new Map([['index.html', html.split('\n')], ['js/app.js', js.split('\n')]]));
    expect(prints('<script src="js/app.js"></script>', 'let x = 1;\nconsole.log(x);')).toBe(true);
    expect(prints('<script src="./js/app.js?v=1" defer></script>', 'console . warn ("hi")')).toBe(true);
    expect(prints('<script>\n  console.log("hi");\n</script>')).toBe(true);
    expect(prints('<script src="js/app.js"></script>', '  // console.log(x);\nlet console_log = 1;')).toBe(false);
    expect(prints('<p>No script yet</p>', 'console.log(1);')).toBe(false); // nothing loads it
    expect(prints('<!-- <script src="js/app.js"></script> -->', 'console.log(1);')).toBe(false);
    expect(prints('<script src="other.js"></script>', 'console.log(1);')).toBe(false);
    // A page that only its script fills, and popups, which the strip shows.
    for (const js of ['console.count("x");', 'alert("Hi");', 'document.write("Hi");', 'document.body.append(card);', 'box.innerHTML += "<p>Hi</p>";', 'title.textContent = "Hi";']) expect(prints('<script src="js/app.js"></script>', js)).toBe(true);
    for (const js of ['if (box.textContent === "Hi") x++;', 'list.append(card);', '// alert("Hi");']) expect(prints('<script src="js/app.js"></script>', js)).toBe(false);

    const files = [{ path: 'index.html', language: 'html' as const }, { path: 'app.js', language: 'javascript' as const }];
    const steps = [
      { id: 1, type: 'new_file' as const, file: 'index.html', code: '<body>\n  <script src="app.js"></script>\n</body>', explanation: '' },
      { id: 2, type: 'new_file' as const, file: 'app.js', code: 'let x = 1;', explanation: '' },
      { id: 3, type: 'add' as const, file: 'app.js', code: 'console.log(x);', explanation: '' },
      { id: 4, type: 'add' as const, file: 'index.html', anchor: { afterLine: 1 }, code: '  <p>Hi</p>', explanation: '' },
    ];
    expect(firstVisibleStep(files, steps)).toBe(3);
    // Filled in before step 3, the printing line is there as soon as step 2 is done.
    expect(firstVisibleStep(files, [steps[0], steps[1], { ...steps[3], id: 3, given: [{ type: 'add', file: 'app.js', code: steps[2].code }] }])).toBe(2);
  });

  it('is quick on a page made to be slow: Home reads every lesson, also ones from someone else', () => {
    const start = Date.now();
    for (const part of ['<a', '<input', '<script', '<script>', '<!--', '<head']) {
      const page = part.repeat(Math.ceil(400_000 / part.length));
      pageShowsSomething(page);
      pagePrints('index.html', new Map([['index.html', [page]]]));
    }
    pagePrints('index.html', new Map([['index.html', [`<script>${'\n'.repeat(400_000)}</script>`]]]));
    expect(Date.now() - start).toBeLessThan(2000);
  });

  const stopwatch = '.cache/fixtures/lesson-d8-LGhKtzRw.json';
  it.skipIf(!existsSync(stopwatch))('opens the Stopwatch preview at the <h1> step (local fixture)', () => {
    const project = readLesson(JSON.parse(readFileSync(stopwatch, 'utf8'))).projects[0];
    expect(project.firstVisibleStep).toBe(5);
    expect(project.steps[4].code).toContain('<h1');
  });
});
