// Browser preview for `npm run dev:webview`: fakes the VS Code API, then shows a screen chosen by the URL hash:
// #home (default), #logos (every language's tag), #setup (nothing installed), #ready (all installed), #installing, #install-failed, #first-run, #many, #open-lesson, #delete, #duplicate, #repeat, #building, #attempts, #error, #model-error,
// #intro, #request (made with a lesson request), #filled (its code from a skipped part), #lesson, #skipping, #mini, #dialog,
// for concept lessons #concepts, #learn, #choice, #short, #short-text, #concepts-done, and for other languages #language (get
// it?), #language-failed, #without (the big warning), #unchecked (a lesson built without its language), #run, #run-ask,
// #run-done. Short answers are checked here, standing in for Claude.
// Not part of the extension build.
import concepts from '../../fixtures/lessons/sample-concepts.json';
import sample from '../../fixtures/lessons/sample-todo.json';
import { answerMatches } from '../../shared/answers';
import { LANGUAGE_TABLE } from '../../shared/languages';
import { readLesson, type Given, type Lesson } from '../../shared/lesson';
import type { BuildStatus, HomeData, SetupItem, ToWebview } from '../../shared/messages';
import { newProgress, recordHint, recordShown, recordTry, type Progress } from '../../shared/progress';
import { languageDialog, runDialog, withoutDialog } from '../../src/code/popups';
import type { View } from './App';

const lesson = readLesson(sample);
const conceptLesson = readLesson(concepts);
const now = new Date().toISOString();

/** Progress in the concept sample at step `index` (0-based), as if the earlier steps were passed. */
function conceptAt(index: number): Progress {
  const p = newProgress(conceptLesson, false, 'p1', now, { tries: 2, hints: true });
  p.projects.p1 = { ...p.projects.p1, index, reached: index };
  return p;
}

// The concept sample finished: one question right first time, one with a hint and a wrong try, one answer shown.
const conceptsDone = conceptAt(conceptLesson.projects[0].steps.length);
conceptsDone.projects.p1.completedAt = now;
conceptsDone.projects.p1 = recordShown(recordTry(recordTry(recordTry(recordTry(recordHint(recordTry(conceptsDone.projects.p1, 9, true), 10), 10, false), 10, true), 13, false), 13, false), 13);

/** The sample as if the learner had asked to skip its CSS and part of its JavaScript: that code is filled in. */
function requestedLesson(): Lesson {
  const requested = structuredClone(lesson);
  const project = requested.projects[0];
  const skipped = (id: number) => (id >= 9 && id <= 14) || id === 17 || id === 18;
  let given: Given[] = [];
  project.steps = project.steps.flatMap((s) => {
    if (skipped(s.id)) {
      given.push({ type: s.type as Given['type'], file: s.file!, anchor: s.anchor as Given['anchor'], code: s.code! });
      return [];
    }
    const before = given;
    given = [];
    return [{ ...s, ...(before.length ? { given: before } : {}) }];
  });
  project.steps.forEach((s, i) => (s.id = i + 1));
  project.estMinutes = 15;
  project.requestNote = 'I skipped the CSS and left out how the text is checked, and split the HTML into smaller steps with more explanation. I couldn’t make the buttons blue, because the project stays the way it is in the video.';
  return { ...requested, request: 'skip the css and focus on the html elements, and make the buttons blue. 15 minutes' };
}
const requested = requestedLesson();
const filledStep = requested.projects[0].steps.findIndex((s) => s.given?.some((g) => g.file === s.file));
const atFilled = newProgress(requested, false, 'p1', now);
atFilled.projects.p1 = { ...atFilled.projects.p1, index: filledStep, reached: filledStep };

const home: HomeData = {
  options: { model: 'opus', minimum: 90, screenCheck: true, request: '', tries: 2, hints: true },
  projectsFolder: 'C:\\Users\\you\\Documents\\Learn to Code',
  checkedModels: { opus: 'claude-opus-5-5' },
  active: [
    { path: 'a', title: 'Stopwatch App', channel: 'Bro Code', status: 'active', step: 22, steps: 64, skipped: 0, projectsDone: 0, projectsTotal: 1, skipping: true, languages: ['javascript', 'css', 'html'], lastOpenedAt: now, hasHtml: true },
    { path: 'd', title: 'Pointers are easy! 👈', kind: 'concepts', channel: 'Bro Code', status: 'active', step: 4, steps: 33, skipped: 0, projectsDone: 0, projectsTotal: 1, languages: ['c'], lastOpenedAt: now, hasHtml: false },
    { path: 'e', title: 'A language that isn’t in the table', kind: 'concepts', channel: 'Fireship', status: 'active', step: 0, steps: 20, skipped: 0, projectsDone: 0, projectsTotal: 1, languages: ['Gleam'], lastOpenedAt: now, hasHtml: false },
  ],
  completed: [
    { path: 'b', title: 'Number Guessing Game', channel: 'Bro Code', status: 'completed', step: 19, steps: 19, skipped: 12, projectsDone: 1, projectsTotal: 1, lastOpenedAt: now, languages: ['python'], completedAt: '2026-11-22T10:00:00Z', hasHtml: false },
    { path: 'c', title: 'Learn CSS flexbox in 10 minutes!', kind: 'concepts', channel: 'Bro Code', status: 'completed', step: 24, steps: 24, skipped: 0, projectsDone: 1, projectsTotal: 1, lastOpenedAt: now, languages: ['css', 'html'], completedAt: '2026-11-30T10:00:00Z', hasHtml: true },
  ],
};
const status: BuildStatus = {
  stages: [
    { id: 'source', label: 'Get the video details and captions' },
    { id: 'verify', label: 'Check it’s a supported tutorial and find its projects' },
    { id: 'screen', label: 'Read the code on the video screen' },
    { id: 'write', label: 'Write the lesson' },
    { id: 'save', label: 'Save the lesson' },
  ],
  stage: 'write',
  percent: 63,
  message: 'Attempt 3: Fixing the differences found…',
  model: 'claude-opus-5-5',
  tokens: { in: 184_200, out: 9_400 },
  usage: { percent: 19, window: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 5400 },
  minimum: 90,
  attempts: [
    { kind: 'write', evidence: ['captions', 'screen'], score: 81, seconds: 52 },
    { kind: 'write', evidence: ['captions', 'screen', 'speech'], score: 84, seconds: 61 },
  ],
  best: 84,
  etaAt: Date.now() + 70_000,
  startedAt: Date.now() - 260_000,
};
// 7 unfinished and 12 finished lessons, for the pages of 5.
const many: HomeData = {
  ...home,
  active: Array.from({ length: 7 }, (_, i) => ({ ...home.active[0], path: `a${i}`, title: `Unfinished lesson ${i + 1}`, step: i * 3 })),
  completed: Array.from({ length: 12 }, (_, i) => ({ ...home.completed[0], path: `b${i}`, title: `Finished lesson ${i + 1}` })),
};
// Every language in the table, three on a card.
const logos: HomeData = {
  ...home,
  active: Array.from({ length: Math.ceil(LANGUAGE_TABLE.length / 3) }, (_, i) => ({
    ...home.active[0],
    path: `l${i}`,
    title: `Languages ${i * 3 + 1} to ${i * 3 + 3}`,
    languages: LANGUAGE_TABLE.slice(i * 3, i * 3 + 3).map((l) => l.id),
  })),
  completed: [{ ...home.completed[0], languages: ['typescript', 'sql', 'html', 'css', 'json'] }],
};
const mini = { ...lesson, title: '3 JavaScript Projects', projects: [0, 1].map((i) => ({ ...lesson.projects[0], id: `p${i + 1}`, folder: `Project ${i + 1}`, title: ['To-Do List', 'Counter'][i] })) };

const missingItems: SetupItem[] = [
  { id: 'claude', name: 'Claude Code', use: 'writes the lessons; needs a Claude subscription', ok: false, required: true, commands: ['claude auth login'], note: 'It’s installed, but not logged in.', steps: ['claude-login'] },
  {
    id: 'agent-reach',
    name: 'Agent Reach',
    use: 'reads YouTube videos',
    ok: false,
    required: true,
    commands: ['uv tool install --system-certs https://github.com/Panniantong/Agent-Reach/releases/download/v1.6.1/agent_reach-1.6.1-py3-none-any.whl --with "yt-dlp[curl-cffi]"', 'uv tool update-shell'],
    steps: ['agent-reach'],
  },
  { id: 'ffmpeg', name: 'ffmpeg', use: 'reads the video’s picture and sound', ok: true, required: true, commands: [] },
  { id: 'whisper', name: 'Whisper', use: 'turns speech into text', ok: false, required: true, commands: [], links: [{ label: 'Model', url: 'https://huggingface.co/ggerganov/whisper.cpp' }] },
];
const installing = ['Claude Code login', 'Agent Reach'];

// A lesson in C, built without C, and what its popups are about.
const inC = structuredClone(lesson);
Object.assign(inC, { title: 'Guessing game in C', channel: 'Bro Code', source: { kind: 'youtube', videoId: 'Hi-Ul47t3nQ', url: 'https://www.youtube.com/watch?v=Hi-Ul47t3nQ' } });
inC.projects[0] = {
  ...inC.projects[0],
  title: 'Guessing game',
  languages: ['c'],
  files: [{ path: 'main.c', language: 'c' }],
  steps: [
    { id: 1, type: 'new_file', file: 'main.c', code: '#include <stdio.h>\n\nint main(void) {\n}', explanation: 'Every C program starts in main.' },
    { id: 2, type: 'add', file: 'main.c', anchor: { afterLine: 3 }, code: '    int guess = 0;', explanation: 'A variable for the guess.' },
    { id: 3, type: 'add', file: 'main.c', anchor: { afterLine: 4 }, code: '    printf("Your guess: ");\n    scanf("%d", &guess);', explanation: 'Ask for a number, and read it.' },
  ],
  finalProject: { 'main.c': '#include <stdio.h>\n\nint main(void) {\n    int guess = 0;\n    printf("Your guess: ");\n    scanf("%d", &guess);\n}\n' },
  confidence: { ...inC.projects[0].confidence, unchecked: ['c'], missing: ['c'] },
};
const inCAt = newProgress(inC, false, 'p1', now);
inCAt.projects.p1 = { ...inCAt.projects.p1, index: 2, reached: 2 };
const inCDone = structuredClone(inCAt);
inCDone.projects.p1 = { ...inCDone.projects.p1, index: 3, reached: 3, completedAt: now };
const chainC = { languages: ['c', 'cpp'], programs: ['gcc.exe'] };
const downloadC = [{ step: 'gcc' as const, mb: 77, disk: 320, from: 'w64devkit, from GitHub' }];
const askingC: BuildStatus = {
  ...status,
  stages: [...status.stages.slice(0, 2), { id: 'language', label: 'Get C' }, ...status.stages.slice(2)],
  stage: 'language',
  percent: 12,
  message: 'Waiting for your answer about C…',
  minimum: undefined,
  attempts: [],
  best: undefined,
  etaAt: undefined,
};

const screens: Record<string, ToWebview[]> = {
  home: [{ type: 'home', data: home }],
  setup: [
    { type: 'home', data: { ...home, active: [], completed: [] } },
    {
      type: 'setup',
      items: missingItems,
    },
  ],
  ready: [
    { type: 'home', data: home },
    {
      type: 'setup',
      items: ['Claude Code', 'Agent Reach', 'Deno', 'ffmpeg', 'Whisper'].map((name) => ({ id: name, name, use: 'needed to build lessons', ok: true, required: true, commands: [] })),
    },
  ],
  installing: [
    { type: 'home', data: { ...home, active: [], completed: [] } },
    { type: 'setup', items: missingItems },
    { type: 'install', state: { steps: installing, done: 1, running: true } },
  ],
  'install-failed': [
    { type: 'home', data: { ...home, active: [], completed: [] } },
    { type: 'setup', items: missingItems },
    {
      type: 'install',
      state: {
        steps: installing,
        done: 1,
        running: false,
        error: 'Install all stopped at Agent Reach: The download failed (curl exit code 6). Check the internet connection. You can run the commands below by hand, then click Check again.',
      },
    },
  ],
  'first-run': [{ type: 'home', data: { ...home, active: [], completed: [] } }],
  many: [{ type: 'home', data: many }],
  logos: [{ type: 'home', data: logos }],
  'open-lesson': [{ type: 'home', data: many, scrollTo: 'continue' }],
  delete: [
    { type: 'home', data: home },
    { type: 'dialog', dialog: { id: 'delete', title: 'Delete “Stopwatch App”?', body: 'The lesson’s folder, with your code and progress, goes to the Recycle Bin.', details: 'C:\\Users\\you\\Documents\\Learn to Code\\Stopwatch App', choices: [{ id: 'delete', label: 'Delete', danger: true }, { id: 'cancel', label: 'Cancel' }], dismiss: 'cancel' } },
  ],
  duplicate: [
    { type: 'home', data: home },
    { type: 'dialog', dialog: { id: 'duplicate', title: 'Duplicate “Stopwatch App”?', body: 'The copy, “Stopwatch App (copy)”, gets a folder of its own. Without your progress, it starts again from step 1.', checkbox: { label: 'Include my progress', checked: true }, choices: [{ id: 'duplicate', label: 'Duplicate', primary: true }, { id: 'cancel', label: 'Cancel' }], dismiss: 'cancel' } },
  ],
  repeat: [
    { type: 'home', data: home },
    { type: 'dialog', dialog: { id: 'repeat', title: 'Repeat “Number Guessing Game”?', items: [{ title: 'Make a Copy:', detail: 'keeps your finished project and starts the lesson again in a new folder.' }, { title: 'Start Over:', detail: 'erases this folder’s code and progress, and starts again from step 1.' }], choices: [{ id: 'copy', label: 'Make a Copy', primary: true }, { id: 'over', label: 'Start Over' }, { id: 'cancel', label: 'Cancel' }], dismiss: 'cancel' } },
  ],
  building: [{ type: 'progress', status: { ...status, minimum: undefined, attempts: [], best: undefined, message: 'Writing the project code…' } }],
  attempts: [{ type: 'progress', status }],
  error: [{ type: 'error', message: 'YouTube refused the download (“Too Many Requests”). Try again in about 58 minutes.', actions: ['retry', 'videoFile', 'home'] }],
  'model-error': [{ type: 'modelError', model: 'opus', reason: 'That model doesn’t exist, or your Claude plan doesn’t include it.', fallback: 'sonnet' }],
  intro: [{ type: 'intro', lesson }],
  request: [{ type: 'intro', lesson: requested }],
  filled: [{ type: 'lesson', lesson: requested, progress: atFilled }],
  lesson: [{ type: 'lesson', lesson, progress: newProgress(lesson, false, 'p1', now) }],
  skipping: [{ type: 'lesson', lesson, progress: newProgress(lesson, true, 'p1', now) }],
  mini: [{ type: 'intro', lesson: mini, pending: ['Calculator'] }, { type: 'progress', status: { ...status, background: true } }],
  dialog: [
    { type: 'home', data: home },
    { type: 'dialog', dialog: { id: 'unfinished', title: 'You’re on step 23 of 64 in “Stopwatch App”.', choices: [{ id: 'continue', label: 'Continue', primary: true }, { id: 'over', label: 'Start over' }, { id: 'new', label: 'Generate New Lesson' }, { id: 'url', label: 'Type in New URL' }], dismiss: 'url' } },
  ],
  concepts: [{ type: 'intro', lesson: conceptLesson, settings: { tries: 2, hints: true } }],
  learn: [{ type: 'lesson', lesson: conceptLesson, progress: conceptAt(0) }],
  choice: [{ type: 'lesson', lesson: conceptLesson, progress: conceptAt(8) }], // step 9
  short: [{ type: 'lesson', lesson: conceptLesson, progress: conceptAt(9) }], // step 10, a code answer
  'short-text': [{ type: 'lesson', lesson: conceptLesson, progress: conceptAt(13) }], // step 14, a written answer
  language: [{ type: 'progress', status: askingC }, { type: 'dialog', dialog: languageDialog(chainC, downloadC, 'C', 'lesson') }],
  'language-failed': [{ type: 'progress', status: askingC }, { type: 'dialog', dialog: languageDialog(chainC, downloadC, 'C', 'lesson', 'The download didn’t work: The download failed (curl exit code 6). Check the internet connection.') }],
  without: [{ type: 'progress', status: askingC }, { type: 'dialog', dialog: withoutDialog(downloadC, 'C') }],
  unchecked: [{ type: 'intro', lesson: inC }],
  run: [{ type: 'lesson', lesson: inC, progress: inCAt }],
  'run-ask': [{ type: 'lesson', lesson: inC, progress: inCAt }, { type: 'dialog', dialog: runDialog() }],
};
// Screens no message leads to directly, set once the app has loaded.
const views: Record<string, View> = {
  'concepts-done': { screen: 'complete', lesson: conceptLesson, progress: conceptsDone, projectId: 'p1' },
  'run-done': { screen: 'complete', lesson: inC, progress: inCDone, projectId: 'p1' },
};

/** Stands in for Claude: checks a short answer of the concept sample on this computer, after a short wait. */
function fakeAnswer({ requestId, stepId, answer }: { requestId: number; stepId: number; answer: string }) {
  const q = conceptLesson.projects[0].steps.find((s) => s.id === stepId)?.question;
  const right = q?.kind === 'short' && answerMatches(answer, q, q.language ?? 'css');
  const feedback = right ? 'Yes, that’s it.' : 'Not quite. Think about which property this topic is about.';
  setTimeout(() => window.postMessage({ type: 'answerChecked', requestId, right, feedback }, '*'), 700);
}

Object.assign(window, {
  acquireVsCodeApi: () => ({
    /** Logs messages meant for the extension, answers "ready" with the chosen screen, and checks short answers. */
    postMessage(message: { type: string }) {
      console.log('→ extension:', message);
      const name = location.hash.slice(1);
      if (message.type === 'checkAnswer') fakeAnswer(message as unknown as Parameters<typeof fakeAnswer>[0]);
      if (message.type !== 'ready') return;
      for (const m of screens[name] ?? (views[name] ? [] : screens.home)) window.postMessage(m, '*');
      if (views[name]) setTimeout(() => (window as unknown as { __setView(v: View): void }).__setView(views[name]), 0);
    },
  }),
});

void import('./main'); // after the fake API exists, since main.tsx asks for it as soon as it loads
