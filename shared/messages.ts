// Messages between the extension host and the webview. Types only, plus small formatters.
import type { Evidence, Lesson, LessonKind } from './lesson';
import type { Progress, QuestionSettings } from './progress';
import { parseVideoId } from './videoId';

export type BuildOptions = {
  model: string; // "opus", "sonnet", "haiku" or a full model name
  minimum: number | null; // minimum confidence, or null for Off
  screenCheck: boolean; // "Check against the video screen"
  request: string; // the lesson request, empty for none
  // Questions: chosen on a lesson's intro, and saved here as the next intro's starting point.
  tries: number | 'unlimited';
  hints: boolean;
};

/** The longest lesson request, in characters. */
export const MAX_REQUEST = 1000;

/** Claude's verdict on a short answer; `offline` says why it was checked on this computer instead. */
export type AnswerVerdict = { right: boolean; feedback: string; offline?: string };

/** A project folder shown on Home under Continue Lesson or Completed Projects. */
export type LessonCard = {
  path: string;
  title: string;
  kind?: LessonKind; // missing in index entries saved before version 3: a type-along lesson
  channel: string;
  status: 'active' | 'completed';
  step: number;
  steps: number;
  skipped: number;
  projectsDone: number;
  projectsTotal: number;
  skipping?: boolean; // started with Enable skipping; missing in index entries saved before version 6
  originalTitle?: string; // the generated name of a renamed lesson or a copy, which an emptied Rename brings back
  languages?: string[]; // the main one first; missing in index entries saved before version 9
  lastOpenedAt: string;
  completedAt?: string;
  hasHtml: boolean;
};

/** A program on Home's setup check (src/setup.ts): whether it's installed, and how to get it. */
export type SetupItem = {
  id: string;
  name: string;
  use: string; // what it's for, in a few words
  ok: boolean;
  required: boolean;
  commands: string[]; // PowerShell commands that install or fix it
  note?: string;
  links?: { label: string; url: string }[];
  steps?: InstallStep[]; // what Install all runs for it; none when it can't
};

/** A step of resources/install.ps1: Install all's, or a language for lessons. */
export type InstallStep = 'claude' | 'claude-login' | 'uv' | 'agent-reach' | 'curl-cffi' | 'deno' | 'ffmpeg' | 'whisper' | 'whisper-model' | LanguageStep;

/** The languages that Learn to Code can download for lessons. */
export type LanguageStep = 'gcc' | 'bash' | 'java' | 'dotnet' | 'go' | 'php' | 'ruby' | 'lua' | 'rust' | 'kotlin' | 'r' | 'julia' | 'dart';

/** Install all's progress for Home's Setup: the steps' names, how many are done, and why it stopped if it failed. */
export type InstallState = { steps: string[]; done: number; running: boolean; error?: string };

/** What Home says under the link box while something building needs is missing. */
export const NOT_READY = 'Necessary requirements not met to generate lesson';

/** The required programs that are missing or not ready: building a lesson needs every one. */
export function missingSetup(items: SetupItem[]): SetupItem[] {
  return items.filter((i) => i.required && !i.ok);
}

/** The themes to choose from, in the learnToCode.theme setting: Learn to Code's own ones, and the one VS Code has. */
export const THEMES = { dark: 'Dark', light: 'Light', contrast: 'High contrast', vscode: 'Same as VS Code' };
export type Theme = keyof typeof THEMES;

/** Returns a theme, or Dark for anything that isn't one. */
export function validTheme(value: unknown): Theme {
  return Object.keys(THEMES).find((id): id is Theme => id === value) ?? 'dark';
}

export type HomeData = {
  options: BuildOptions;
  active: LessonCard[];
  completed: LessonCard[];
  projectsFolder: string;
  /** Full model names already checked this session, by the name picked. */
  checkedModels: Record<string, string>;
};

export type AttemptRow = { project?: string; kind: 'write' | 'repair'; evidence: Evidence[]; score?: number; seconds: number };

export type BuildStatus = {
  stages: { id: string; label: string }[];
  stage: string;
  percent: number;
  message: string;
  model?: string; // full name of the model writing the lesson
  tokens: { in: number; out: number };
  usage?: { percent: number; window: 'five_hour' | 'seven_day'; resetsAt: number }; // resetsAt in epoch seconds
  minimum?: number;
  attempts: AttemptRow[];
  best?: number;
  etaAt?: number; // epoch ms when the current stage or attempt should finish
  startedAt: number; // epoch ms
  /** True once the first mini lesson is playable and the rest build in the background. */
  background?: boolean;
};

/** A popup button: `primary` is the main choice, `danger` marks one that does harm (shown in red), `minor` a smaller one. */
export type DialogChoice = { id: string; label: string; primary?: boolean; danger?: boolean; minor?: boolean };
/**
 * A popup inside the panel. `dismiss` is the answer used when it's closed without a choice.
 * `checkbox` adds one tick box above the buttons, sent back with the answer (Duplicate's Include my progress). `alert`
 * makes it a big red warning; `note` is a last line above the buttons.
 */
export type Dialog = {
  id: string;
  title: string;
  alert?: boolean;
  body?: string;
  items?: { title: string; detail?: string }[];
  note?: string;
  checkbox?: { label: string; checked: boolean };
  choices: DialogChoice[];
  details?: string;
  dismiss: string;
};

export type ErrorAction = 'retry' | 'home' | 'videoFile';

export type ToWebview =
  | { type: 'home'; data: HomeData; url?: string; scrollTo?: 'continue' } // scrollTo: Open Lesson from the command
  | { type: 'setup'; items: SetupItem[] } // the setup check's results, for Home
  | { type: 'install'; state?: InstallState } // Install all's progress; none once it has finished well
  | { type: 'progress'; status: BuildStatus }
  | { type: 'intro'; lesson: Lesson; note?: string; pending?: string[]; settings?: QuestionSettings } // settings: the last ones chosen
  | { type: 'lesson'; lesson: Lesson; progress: Progress; pending?: string[] }
  | { type: 'lessonUpdated'; lesson: Lesson; pending: string[] }
  | { type: 'error'; title?: string; message: string; details?: string; actions: ErrorAction[] }
  | { type: 'modelError'; model: string; reason: string; fallback?: string }
  | { type: 'modelChecked'; model: string; fullName: string }
  | { type: 'dialog'; dialog: Dialog }
  | { type: 'closeDialog'; id: string }
  | { type: 'preview'; open: boolean } // the preview opened or closed
  | { type: 'theme'; theme: Theme } // it was changed, here or in VS Code's settings
  | ({ type: 'answerChecked'; requestId: number } & AnswerVerdict);

export type FromWebview =
  | { type: 'ready' }
  | { type: 'home' }
  | { type: 'build'; url: string; options: BuildOptions }
  | { type: 'setOptions'; options: BuildOptions }
  | { type: 'setTheme'; theme: Theme }
  | { type: 'checkModel'; model: string }
  | { type: 'useModel'; model: string }
  | { type: 'checkSetup' } // Home's Check again
  | { type: 'installAll' } // Setup's Install all
  | { type: 'uploadLesson' } // pick a lesson folder that isn't listed
  | { type: 'openLessonFile' } // pick a lesson.json
  | { type: 'openVideoFile' }
  | { type: 'trySample'; sample?: 'concepts' } // the type-along sample, or the concept sample
  | { type: 'continue'; path: string; skipped?: boolean }
  | { type: 'repeat'; path: string }
  | { type: 'removeFromList'; path: string }
  | { type: 'delete'; path: string } // move the folder to the Recycle Bin
  | { type: 'rename'; path: string; title: string } // the lesson's name, and its folder to match; empty: the generated name
  | { type: 'duplicate'; path: string } // asks whether to include progress, then copies the folder
  | { type: 'showFolder'; path: string } // reveal in the file explorer
  | { type: 'openFolder'; path?: string } // open in a new VS Code window; no path: the current lesson's folder
  | { type: 'openInBrowser'; path?: string }
  | { type: 'cancel' }
  | { type: 'useBest' } // stop retrying and keep the best lesson so far
  | { type: 'retry' }
  | { type: 'rebuild'; useAudio: boolean }
  | { type: 'start'; skipping: boolean; projectId: string; settings?: QuestionSettings }
  | { type: 'saveProgress'; progress: Progress }
  | { type: 'saveExit'; progress: Progress }
  | { type: 'showPreview' }
  | { type: 'closePreview' }
  | { type: 'run' } // start the lesson's program in a terminal
  | { type: 'openVideo'; seconds: number }
  | { type: 'dialogAnswer'; id: string; choice: string; checked?: boolean }
  | { type: 'checkAnswer'; requestId: number; stepId: number; answer: string } // a short answer for Claude to check
  | { type: 'crashed'; details: string }; // a screen couldn't be drawn; for the output panel

/** Formats seconds as m:ss (or h:mm:ss for long videos). */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Formats a length of time for people: "45 s", "12 min", "1 h 45 min". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** Writes a count with its noun: "1 question", "3 questions", "2 tries". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Formats a token count compactly: 950, 9.4k, 184k, 1.2M. */
export function formatTokens(n: number): string {
  // The limits are where rounding would reach the next size, so 999,999 is 1.0M, not 1000k.
  if (n < 999.5) return String(Math.round(n));
  if (n < 9950) return `${(n / 1000).toFixed(1)}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** Says when a usage limit resets (epoch seconds): "at 3:40 AM", "Monday at 3:40 AM" on another day, or a date from a week on. */
export function resetTime(epochSec: number, now = new Date()): string {
  const d = new Date(epochSec * 1000);
  const time = `at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  if (d.toDateString() === now.toDateString()) return time;
  const day = d.getTime() - now.getTime() < 6 * 86_400_000 ? d.toLocaleDateString([], { weekday: 'long' }) : d.toLocaleDateString([], { month: 'long', day: 'numeric' });
  return `${day} ${time}`;
}

/** Says whether a lesson can link to its video on YouTube, and returns the video ID if so. */
export function lessonVideoId(lesson: Lesson): string | undefined {
  if (lesson.source.kind === 'youtube') return lesson.source.videoId;
  if (lesson.source.kind === 'file' && lesson.source.youtubeUrl) return parseVideoId(lesson.source.youtubeUrl) ?? undefined;
  return undefined;
}
