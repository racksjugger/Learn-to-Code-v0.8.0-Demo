// Turns Claude's outputs into a validated project (steps, lint, score, first visible step). No network, no Claude.
import { SAFE_PATH, type Evidence, type Project } from '../../shared/lesson';
import { firstVisibleStep } from '../../shared/visible';
import type { ProjectResult } from '../claude/prompts';
import { scoreProject, type ScreenIndex, type Scored } from '../confidence';
import { lintLesson } from '../lint';
import { UserError } from '../proc';
import { lessonMinutes } from './fit';
import { buildSteps, type PlannedStep, type ProjectFile } from './steps';

/** Tidies a path the way Claude might write it ("./css\\style.css" → "css/style.css"). */
export function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

/** Cleans Claude's files: only web files, safe relative paths, LF line endings, no trailing spaces, no blank lines at either end. */
export function normalizeFiles(files: ProjectResult['files']): ProjectFile[] {
  const seen = new Set<string>();
  const out: ProjectFile[] = [];
  for (const f of files) {
    const path = normalizePath(f.path);
    if (!/\.(html?|css|m?js)$/i.test(path)) continue; // such as README.md or data.json
    if (!SAFE_PATH.test(path)) throw new UserError(`The generated lesson used an unsafe file name (“${f.path}”), so it was rejected.`);
    if (seen.has(path)) throw new Error(`The generated project lists ${path} twice.`);
    seen.add(path);
    const lines = f.content.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''));
    while (lines.length && !lines[0]) lines.shift();
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    if (lines.length) out.push({ path, language: f.language, lines });
  }
  if (!out.length) throw new Error('The generated project has no code.');
  return out;
}

export type AssembleInput = {
  id: string;
  folder: string;
  timeRange?: [number, number];
  intro: Pick<ProjectResult, 'title' | 'summary' | 'youWillBuild' | 'objectives' | 'prerequisites'>;
  gaps: string[];
  files: ProjectFile[];
  plan: { steps: PlannedStep[] };
  durationSec: number;
  evidence: Evidence[];
  screen?: ScreenIndex;
  spoken: string;
  minutes?: number; // the length the learner asked for, if any
  requestNote?: string; // what was done about their lesson request
};

/** Builds a project from the files and the step plan and scores it; `build` is filled in by the attempt loop. */
export function assembleProject(a: AssembleInput): { project: Project; scored: Scored; repairs: string[] } {
  const planned = a.plan.steps.map((s) => ({ ...s, file: normalizePath(s.file) }));
  const { steps, repairs } = buildSteps(a.files, planned, a.durationSec);
  const finalProject = Object.fromEntries(a.files.map((f) => [f.path, `${f.lines.join('\n')}\n`]));
  const fileList = a.files.map((f) => ({ path: f.path, language: f.language }));
  const lint = lintLesson(steps, fileList, finalProject);
  const scored = scoreProject({ files: a.files, steps, screen: a.screen, spoken: a.spoken, checksPassed: lint.passed });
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
    confidence: scored.confidence,
    firstVisibleStep: firstVisibleStep(fileList, scored.steps),
    build: { evidence: a.evidence, attempts: [], chosen: 0 },
    warnings: [...a.gaps.slice(0, 5), ...lint.problems, ...lint.notes],
    ...(a.requestNote ? { requestNote: a.requestNote } : {}),
  };
  return { project, scored, repairs };
}
