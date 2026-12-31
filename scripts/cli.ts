// Dev CLI: builds a lesson from a terminal, without VS Code.
// Usage: npm run build:ext, then  node dist/cli.js <youtube-url | video-file> [out.json]
// Env vars: LESSON_MODEL (opus), VERIFY_MODEL (haiku), SCREEN_MODEL (haiku), MINIMUM (e.g. 90), SCREEN (1 = check the
// screen, default 1), AUDIO (1 = transcribe the audio), FRESH (1 = ignore a saved lesson), PROJECTS (all | one:N),
// REQUEST (a lesson request), YOUTUBE_URL (credit for a video file), CACHE_DIR (.cache/cli), and tool paths CLAUDE_PATH,
// AGENT_REACH_PATH, YT_DLP_PATH, FFMPEG_PATH, WHISPER_PATH, WHISPER_MODEL, LANGUAGE_PATHS (JSON: {"c": "…\\gcc.exe"}).
// A language that isn't on this PC isn't asked about: its lesson is built without it.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { formatTokens } from '../shared/messages';
import { isCodeStep } from '../shared/replay';
import { parseVideoId } from '../shared/videoId';
import { buildLesson, type BuildInput } from '../src/pipeline';
import { Cache } from '../src/store';

/** Builds one lesson from the command line and writes it as JSON. */
async function main(): Promise<void> {
  const [target, out] = process.argv.slice(2);
  if (!target) {
    console.error('Usage: node dist/cli.js <youtube-url | video-file> [out.json]');
    process.exit(2);
  }
  const env = process.env;
  const videoId = parseVideoId(target);
  const input: BuildInput = videoId && !existsSync(target) ? { kind: 'youtube', videoId } : { kind: 'file', path: path.resolve(target), youtubeUrl: env.YOUTUBE_URL };
  const cacheDir = path.resolve(env.CACHE_DIR || path.join('.cache', 'cli'));
  const controller = new AbortController();
  process.on('SIGINT', () => controller.abort());
  let last = '';
  const lesson = await buildLesson(
    {
      input,
      model: env.LESSON_MODEL || 'opus',
      minimum: env.MINIMUM ? Number(env.MINIMUM) : undefined,
      screenCheck: env.SCREEN !== '0',
      useAudio: env.AUDIO === '1',
      fresh: env.FRESH === '1',
      request: env.REQUEST?.trim() || undefined,
    },
    {
      cache: new Cache(cacheDir),
      tools: {
        claudePath: env.CLAUDE_PATH || 'claude',
        agentReachPath: env.AGENT_REACH_PATH || 'agent-reach',
        ytDlpPath: env.YT_DLP_PATH,
        ffmpegPath: env.FFMPEG_PATH,
        whisperPath: env.WHISPER_PATH,
        whisperModel: env.WHISPER_MODEL,
        ytDlpConfigDir: path.join(cacheDir, 'yt-dlp-config'),
        languagePaths: () => JSON.parse(env.LANGUAGE_PATHS || '{}') as Record<string, string>,
        resources: path.join(__dirname, '..', 'resources'),
      },
      verifyModel: env.VERIFY_MODEL || 'haiku',
      screenModel: env.SCREEN_MODEL || 'haiku',
      signal: controller.signal,
      status: (s) => {
        const line = `[${String(s.percent).padStart(3)}%] ${s.stage}: ${s.message}`;
        if (line !== last) console.log(`${line}  (${formatTokens(s.tokens.in)} in / ${formatTokens(s.tokens.out)} out${s.usage ? `, usage ${s.usage.percent}%` : ''})`);
        last = line;
      },
      log: (line) => console.log(`       ${line}`),
      ask: async (d) => {
        const answer = d.id === 'projects' ? env.PROJECTS || 'all' : d.id === 'unlikely' || d.id === 'usage-limit' ? (d.choices[0].id) : d.id === 'long-video' ? 'continue' : d.dismiss;
        console.log(`  ? ${d.title} ${d.body ?? ''} ${d.items?.map((i) => `\n    - ${i.title}: ${i.detail ?? ''}`).join('') ?? ''}\n  → ${answer}`);
        return answer;
      },
      closeDialog: () => {},
      getLanguage: async () => false,
      onPartial: (l, pending) => console.log(`  Mini lesson ready: ${l.projects.at(-1)?.title}. Still building: ${pending.join(', ')}`),
    },
  );
  const file = out ?? path.join(cacheDir, 'out', `${lesson.id}.json`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(lesson, null, 2)}\n`);
  for (const p of lesson.projects) {
    const c = p.confidence;
    if (lesson.kind === 'concepts') {
      const questions = p.steps.filter((s) => s.type === 'question');
      const choice = questions.filter((s) => s.question?.kind === 'choice').length;
      const example = c.method === 'screen' ? `the example matches the screen ${c.overall}%` : 'the example wasn’t checked against the screen';
      console.log(`${p.title}: concept lesson, ${p.topics?.length ?? 0} topics, ${questions.length} questions (${choice} multiple choice), ${p.steps.filter(isCodeStep).length} code steps; ${example}${p.questionChecks ? `; question checks ${JSON.stringify(p.questionChecks)}` : ''}.`);
      continue;
    }
    console.log(`${p.title}: ${p.steps.length} steps, ${c.method === 'screen' ? 'matches the screen' : 'estimate'} ${c.overall}% (lines matched ${c.lines.matched}, differ ${c.lines.differs}, unseen ${c.lines.unseen}; names said ${c.captionNames}%; checks ${c.checksPassed ? 'passed' : 'failed'}), ${p.build.attempts.length} attempt(s).`);
  }
  console.log(`Wrote ${file}.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
