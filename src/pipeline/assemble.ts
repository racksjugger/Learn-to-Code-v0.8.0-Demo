// Turns Claude's outputs into a validated project (steps, lint, score, first visible step). No network, no Claude.
import { SAFE_PATH, type Evidence, type Project } from '../../shared/lesson';
import { firstVisibleStep } from '../../shared/visible';
import type { ProjectResult } from '../claude/prompts';
import type { CodeCheck } from '../code/check';
import { scoreProject, type ScreenIndex, type Scored } from '../confidence';
import { lintLesson } from '../lint';
import { UserError } from '../proc';
import { lessonMinutes } from './fit';
import { fileLanguage, lessonPath } from './languages';
import { buildSteps, type PlannedStep, type ProjectFile } from './steps';

// Files about running a project rather than its code, which Claude adds now and then. Package.java is code.
const PROJECT_FILE = /(^|\/)((readme|licen[cs]e|changelog|requirements|package(-lock)?|tsconfig|cargo|pom)(\.(md|txt|json|toml|xml))?|(makefile|dockerfile|cmakelists|gemfile|[^/]+\.(\w+proj|sln|gradle|cabal|lock|mod|sum))(\.\w+)?)$/i;

/** Tidies a path the way Claude might write it ("./css\\style.css" or "/css/style.css" → "css/style.css"). */
export function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^(\.?\/)+/, '');
}

/**
 * Cleans Claude's files: safe relative paths with endings that lessons can have, LF line endings, no trailing spaces, no
 * blank lines at either end. Files such as README.md and .htaccess are left out, unless there's nothing else. When a file
 * is there twice, the last version counts.
 */
export function normalizeFiles(files: ProjectResult['files']): ProjectFile[] {
  const out = new Map<string, ProjectFile>(); // by path in small letters: Style.css and style.css are one file on Windows
  const named = (tidy: (path: string) => string) => files.map((f) => ({ ...f, path: lessonPath(tidy(f.path), f.language) }));
  const code = named(normalizePath).filter((f) => f.path && !PROJECT_FILE.test(f.path));
  for (const f of code.length ? code : named((path) => normalizePath(path).replace(/(^|\/)\.(?=\w)/g, '$1'))) { // .bashrc becomes bashrc.sh
    const { path } = f;
    if (!path) continue;
    if (!SAFE_PATH.test(path)) throw new UserError(`The generated lesson used an unsafe file name (“${f.path}”), so it was rejected.`);
    const lines = f.content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''));
    while (lines.length && !lines[0]) lines.shift();
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    if (lines.length) out.set(path.toLowerCase(), { path, language: fileLanguage(path, f.language), lines });
  }
  if (!out.size) throw new Error('The generated project has no code.');
  return [...out.values()];
}

export type AssembleInput = {
  id: string;
  folder: string;
  timeRange?: [number, number];
  intro: Pick<ProjectResult, 'title' | 'summary' | 'youWillBuild' | 'objectives' | 'prerequisites'>;
  gaps: string[];
  notes: string[]; // shown first in the lesson's notes
  files: ProjectFile[];
  check: CodeCheck; // what the languages' own programs said about the files (code.ts)
  plan: { steps: PlannedStep[] };
  durationSec: number;
  evidence: Evidence[];
  screen?: ScreenIndex;
  spoken: string;
  minutes?: number; // the length the learner asked for, if any
  requestNote?: string; // what was done about their lesson request
};

/**
 * Builds a project from the files and the step plan and scores it; `build` is filled in by the attempt loop. `mistakes`
 * are the ones that the checks still find in the code.
 */
export function assembleProject(a: AssembleInput): { project: Project; scored: Scored; repairs: string[]; mistakes: string[] } {
  const planned = a.plan.steps.map((s) => ({ ...s, file: normalizePath(s.file) }));
  const { steps, repairs } = buildSteps(a.files, planned, a.durationSec);
  const finalProject = Object.fromEntries(a.files.map((f) => [f.path, `${f.lines.join('\n')}\n`]));
  const fileList = a.files.map((f) => ({ path: f.path, language: f.language }));
  const lint = lintLesson(steps, fileList, finalProject);
  const { check } = a;
  const mistakes = [...lint.problems, ...check.problems];
  const unchecked = lint.unchecked.filter((l) => !check.checked.includes(l));
  const scored = scoreProject({ files: a.files, steps, screen: a.screen, spoken: a.spoken, checksPassed: !mistakes.length, unchecked });
  const doubts = check.doubts.length ? [`SQLite, which Learn to Code checks SQL with, didn’t accept some of it. That can be a difference between databases: ${check.doubts.join('; ')}.`] : [];
  const project: Project = {
    id: a.id,
    title: a.intro.title.trim() || 'Project',
    folder: a.folder,
    ...(a.timeRange ? { timeRange: a.timeRange } : {}),
    intro: { summary: a.intro.summary, youWillBuild: a.intro.youWillBuild, objectives: a.intro.objectives, prerequisites: a.intro.prerequisites },
    languages: [...new Set(a.files.map((f) => f.language))],
    estMinutes: lessonMinutes(steps, a.minutes),
    files: fileList,
    steps: scored.steps,
    finalProject,
    confidence: { ...scored.confidence, ...(check.missing.length ? { missing: check.missing } : {}) },
    firstVisibleStep: firstVisibleStep(fileList, scored.steps),
    build: { evidence: a.evidence, attempts: [], chosen: 0 },
    warnings: [...a.notes, ...a.gaps.slice(0, 5), ...mistakes, ...lint.notes, ...check.notes, ...doubts],
    ...(a.requestNote ? { requestNote: a.requestNote } : {}),
  };
  return { project, scored, repairs, mistakes };
}
