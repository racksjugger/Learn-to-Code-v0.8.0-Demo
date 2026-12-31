// Checking and fixing a lesson's code while it's built, and getting its language. Claude's
// answers are written here; nothing calls it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { askClaude } from '../src/claude/client';
import { NOTHING_CHECKED, type CodeCheck } from '../src/code/check';
import type { Download } from '../src/code/common';
import { languageDialog, runDialog, withoutDialog } from '../src/code/popups';
import { toolchainOf } from '../src/code/toolchains';
import { assembleProject } from '../src/pipeline/assemble';
import { checkAndFix, getLanguages, type FixJob } from '../src/pipeline/code';
import type { Tools } from '../src/pipeline/evidence';
import { Tracker } from '../src/pipeline/status';
import type { ProjectFile } from '../src/pipeline/steps';
import { CancelledError } from '../src/proc';

const tools: Tools = { claudePath: 'claude', agentReachPath: 'agent-reach', ytDlpConfigDir: '', languagePaths: () => ({}), resources: '' };

/** A lesson file from its text. */
function file(path: string, language: string, code: string): ProjectFile {
  return { path, language, lines: code.split('\n') };
}

/** A fix job whose Claude answers with these files; `asked` collects the prompts it got. */
function job(answer: ProjectFile[] | Error, asked: string[] = []): FixJob {
  const ask = (async (req: { prompt: string }) => {
    asked.push(req.prompt);
    if (answer instanceof Error) throw answer;
    return { data: { files: answer.map((f) => ({ path: f.path, language: f.language, content: f.lines.join('\n') })), changes: ['Closed the bracket.'] } };
  }) as unknown as typeof askClaude;
  const details = { title: 'Alerts', channel: '', description: '', durationSec: 60 };
  return { tools, model: 'sonnet', details, claude: { claudePath: 'claude' }, say: () => {}, timed: (_key, _sec, work) => work, ask };
}

const broken = file('script.js', 'javascript', 'const a = 1;\nconst b = 2;\nalert(a + b;\nalert("bye");');
const right = file('script.js', 'javascript', 'const a = 1;\nconst b = 2;\nalert(a + b);\nalert("bye");');

describe('fixing mistakes in the code', () => {
  it('leaves correct code alone, without asking Claude', async () => {
    const asked: string[] = [];
    expect((await checkAndFix([right], job([broken], asked))).files).toEqual([right]);
    expect(asked).toEqual([]);
  });

  it('has Claude fix a mistake once, telling it what and where', async () => {
    const asked: string[] = [];
    expect((await checkAndFix([broken], job([right], asked))).files).toEqual([right]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('- script.js line 3: Unexpected token');
  });

  it('keeps the code when a fix doesn’t help, leaves code out, or fails', async () => {
    const other = file('other.js', 'javascript', right.lines.join('\n'));
    const short = file('script.js', 'javascript', 'const a = 1;\nconst b = 2;');
    for (const answer of [[broken], [other], [short], new Error('Usage limit reached')]) expect((await checkAndFix([broken], job(answer))).files).toEqual([broken]);
  });

  it('stops when the learner cancels', async () => {
    await expect(checkAndFix([broken], job(new CancelledError()))).rejects.toThrow(CancelledError);
  });
});

describe('what the checks said, in the lesson', () => {
  const main = file('main.c', 'c', 'int main(void) {\n    return 0;\n}');
  /** The lesson's project for main.c, with a check's result. */
  const built = (check: Partial<CodeCheck>) =>
    assembleProject({
      id: 'p1',
      folder: '',
      intro: { title: 'Return', summary: '', youWillBuild: '', objectives: [], prerequisites: [] },
      gaps: [],
      notes: [],
      files: [main],
      check: { ...NOTHING_CHECKED, ...check },
      plan: { steps: [{ file: 'main.c', lines: [{ from: 1, to: 3 }], explanation: 'All of it.' }] },
      durationSec: 60,
      evidence: ['captions'],
      spoken: ' int main return ',
    });

  it('counts a mistake against the score, and passes it on to a repair', () => {
    const { project, mistakes } = built({ checked: ['c'], problems: ['main.c line 2: expected ‘;’'] });
    expect(project.confidence).toMatchObject({ checksPassed: false });
    expect(project.confidence.overall).toBeLessThanOrEqual(50);
    expect(project.warnings).toContain('main.c line 2: expected ‘;’');
    expect(mistakes).toEqual(['main.c line 2: expected ‘;’']);
  });

  it('says which languages nothing checked, and which ones it was built without', () => {
    expect(built({ checked: ['c'] }).project.confidence).not.toHaveProperty('unchecked');
    expect(built({}).project.confidence.unchecked).toEqual(['c']);
    expect(built({}).project.confidence).not.toHaveProperty('missing');
    expect(built({ missing: ['c'] }).project.confidence).toMatchObject({ unchecked: ['c'], missing: ['c'], checksPassed: true });
  });

  it('only notes what can be a difference between databases', () => {
    const { project, mistakes } = built({ doubts: ['main.sql line 3: near "MODIFY": syntax error'] });
    expect(project.confidence.checksPassed).toBe(true);
    expect(project.warnings?.[0]).toMatch(/difference between databases: main\.sql line 3/);
    expect(mistakes).toEqual([]);
  });
});

describe('getting a video’s language', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Runs the question for some languages, with C and Bash missing from this PC. Returns what it asked about. */
  async function asking(languages: string[], answer: boolean | Error): Promise<{ asked: string[]; stages: string[] }> {
    for (const language of ['c', 'bash']) vi.spyOn(toolchainOf(language)!, 'look').mockReturnValue([]);
    const asked: string[] = [];
    const t = new Tracker(() => {}, { source: 'Read', verify: 'Check', write: 'Write' });
    const getLanguage = async (_chain: unknown, name: string) => {
      asked.push(name);
      if (answer instanceof Error) throw answer;
      return answer;
    };
    await getLanguages(languages, { tools, signal: new AbortController().signal, log: () => {}, getLanguage }, t);
    return { asked, stages: t.status.stages.map((s) => s.label) };
  }

  it('asks only for a language that has a check and isn’t here, once for C and C++', async () => {
    expect(await asking(['cpp', 'c'], true)).toEqual({ asked: ['C++'], stages: ['Read', 'Check', 'Get C++', 'Write'] });
    expect(await asking(['c', 'bash'], true)).toEqual({ asked: ['C', 'Bash'], stages: ['Read', 'Check', 'Get C and Bash', 'Write'] });
    expect(await asking(['javascript', 'html', 'css', 'haskell', 'Gleam'], true)).toEqual({ asked: [], stages: ['Read', 'Check', 'Write'] });
  });

  it('takes a language off the list of what’s done when the lesson is built without it', async () => {
    expect((await asking(['c', 'bash'], false)).stages).toEqual(['Read', 'Check', 'Write']);
  });

  it('stops the build when the learner cancels', async () => {
    await expect(asking(['c'], new CancelledError())).rejects.toThrow(CancelledError);
  });
});

describe('the popups about a language', () => {
  const c = toolchainOf('c')!;
  const downloads = [c.download!];

  it('make the download the main choice, and building without it a small one', () => {
    const { choices, dismiss, items } = languageDialog(c, downloads, 'C', 'lesson');
    expect(choices.map((x) => x.id)).toEqual(['download', 'connect', 'cancel', 'without']);
    expect(choices.filter((x) => x.primary).map((x) => x.id)).toEqual(['download']);
    expect(choices.find((x) => x.id === 'without')).toMatchObject({ minor: true });
    expect(dismiss).toBe('cancel');
    expect(items![0].detail).toBe('about 77 MB, only once, and 320 MB on your disk (w64devkit, from GitHub). Later videos in C and C++ use it too.');
    expect(languageDialog(c, downloads, 'C', 'run').choices.map((x) => x.id)).toEqual(['download', 'connect', 'cancel']); // nothing to run without it
    expect(languageDialog(c, downloads, 'C', 'lesson', 'The download failed.').body).toBe('The download failed.');
    expect(languageDialog(toolchainOf('python')!, [], 'Python', 'run').choices.map((x) => x.id)).toEqual(['again', 'connect', 'cancel']);
  });

  it('say what comes along with a language that needs another one', () => {
    const [java, kotlin] = [toolchainOf('java')!, toolchainOf('kotlin')!];
    const detail = (downloads: Download[]) => languageDialog(kotlin, downloads, 'Kotlin', 'lesson').items![0].detail;
    expect(detail([java.download!, kotlin.download!])).toBe(
      'about 233 MB, only once, and 403 MB on your disk (JetBrains, from GitHub). It comes with Java, which Kotlin needs (Eclipse Temurin, from GitHub). Later videos in Kotlin use it too.',
    );
    expect(detail([kotlin.download!])).toMatch(/^about 92 MB, only once, and 99 MB on your disk \(JetBrains, from GitHub\)\. Later/);
    expect(withoutDialog([java.download!, kotlin.download!], 'Kotlin').note).toContain('takes about 233 MB');
    expect(languageDialog(toolchainOf('julia')!, [toolchainOf('julia')!.download!], 'Julia', 'lesson').items![0].detail).toContain('1.1 GB on your disk');
  });

  it('warn in red before building without it, with the download as the main choice', () => {
    const { alert, choices, dismiss, items, note } = withoutDialog(downloads, 'C');
    expect(alert).toBe(true);
    expect(items!.map((i) => i.title)).toEqual(['Your lesson can have mistakes in its code.', 'You can’t run your program.', 'Getting C later doesn’t fix this lesson.']);
    expect(note).toMatch(/strongly recommend/);
    expect(choices).toEqual([expect.objectContaining({ id: 'download', primary: true }), expect.objectContaining({ id: 'anyway', danger: true })]);
    expect(dismiss).toBe('back');
  });

  it('don’t run a program from elsewhere by accident', () => {
    const { choices, dismiss } = runDialog();
    expect(choices.find((x) => x.primary)?.id).toBe('cancel');
    expect(dismiss).toBe('cancel');
  });
});
