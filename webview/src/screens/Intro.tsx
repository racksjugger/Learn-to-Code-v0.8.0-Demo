import { useLayoutEffect, useState } from 'react';
import { languageNames } from '../../../shared/languages';
import type { Confidence, Lesson, Project } from '../../../shared/lesson';
import { formatTime, lessonVideoId, plural, type BuildStatus } from '../../../shared/messages';
import { DEFAULT_QUESTION_SETTINGS, type QuestionSettings } from '../../../shared/progress';
import { isCodeStep } from '../../../shared/replay';
import { QuestionOptions } from '../components/QuestionOptions';
import { parseTries } from '../homeInput';
import { send } from '../vscode';

type Props = { lesson: Lesson; note?: string; settings?: QuestionSettings; pending: string[]; background?: BuildStatus };

/** Focuses a button when it appears, without scrolling to it: a long intro has to open at its top, where its warnings are. */
function focusInPlace(button: HTMLButtonElement | null): void {
  button?.focus({ preventScroll: true });
}

/**
 * Lesson introduction: what you'll build or learn, the confidence badge or the
 * question checks, the model and attempts, Enable skipping and the Questions settings (fixed once you start), mini
 * lessons, and Start.
 */
export function Intro({ lesson, note, settings: lastSettings, pending, background }: Props) {
  const [skipping, setSkipping] = useState(false);
  const [settings, setSettings] = useState<QuestionSettings>(lastSettings ?? DEFAULT_QUESTION_SETTINGS);
  const hasQuestions = lesson.projects.some((p) => p.steps.some((s) => s.type === 'question'));
  const [confirming, setConfirming] = useState<string | null>(null);
  useLayoutEffect(() => {
    window.scrollTo(0, 0); // not where the last screen was scrolled to. In new versions of VS Code it returns a promise, which React would call
  }, []);
  const multi = lesson.projects.length > 1 || pending.length > 0;
  const concepts = lesson.kind === 'concepts';
  // A sample lesson was written by hand, without a video, so it has no score and no video to credit.
  const sample = lesson.source.kind === 'sample';
  const first = lesson.projects[0];
  const project = multi ? undefined : first;
  const videoId = lessonVideoId(lesson);
  const attempts = lesson.projects.reduce((n, p) => n + p.build.attempts.length, 0);
  // A low score on a type-along lesson asks first; a concept lesson's example isn't the video's project, so it doesn't.
  const start = (p: Project, sure = false) => {
    // A number of tries that can't be used has a message under its box: it's asked for again, instead of starting with the last good one.
    const tries = document.querySelector<HTMLInputElement>('#tries:enabled');
    if (tries && parseTries(tries.value) === undefined) return tries.focus();
    if (!sure && !concepts && !sample && p.confidence.overall < 40) return setConfirming(p.id);
    send({ type: 'start', skipping, projectId: p.id, settings });
  };
  /** The question before starting a lesson with a low score, where its Start button is. */
  const confirm = (p: Project) => (
    <div className="confirm" role="alert">
      <p>This lesson may differ a lot from the video. Continue anyway?</p>
      <div className="row">
        <button ref={focusInPlace} onClick={() => start(p, true)}>
          Continue anyway
        </button>
        <button
          className="secondary"
          onClick={(e) => {
            e.currentTarget.closest('.card')?.querySelector<HTMLElement>('.card-actions button')?.focus();
            setConfirming(null);
          }}
        >
          Back
        </button>
      </div>
    </div>
  );

  return (
    <main className="intro narrow">
      <p className="eyebrow">{multi ? `${lesson.projects.length + pending.length} mini lessons` : concepts ? 'Concept lesson' : 'Type-along lesson'}</p>
      <h1>{lesson.title}</h1>
      {!sample && (
        <p className="muted">
          Based on a video by {lesson.channel || 'an unknown creator'}
          {videoId && (
            <>
              {' · '}
              <button className="link" onClick={() => send({ type: 'openVideo', seconds: 0 })}>
                Watch on YouTube
              </button>
            </>
          )}
        </p>
      )}
      {note && <p className="note" role="status">{note}</p>}
      {lesson.request && (
        <div className="note request">
          <p>Lesson request: “{lesson.request}”</p>
          {project?.requestNote && <p>{project.requestNote}</p>}
        </div>
      )}
      {concepts && <p className="muted">This {sample ? 'lesson' : 'video'} explains ideas rather than building a project. You’ll learn each idea, type a short example, and answer questions about it.</p>}
      {project && !sample && (concepts ? <ConceptChecks project={project} /> : <ConfidenceBadge confidence={project.confidence} />)}
      <CodeNotice lesson={lesson} />
      {(lesson.model || attempts > 1) && (
        <p className="muted small">{[lesson.model && `Written by ${lesson.model}`, attempts > 1 && `${attempts} attempts`].filter(Boolean).join(' · ')}</p>
      )}

      {project ? (
        concepts ? (
          <ConceptDetails lesson={lesson} project={project} />
        ) : (
          <ProjectDetails project={project} />
        )
      ) : (
        <section aria-label="Mini lessons">
          <p>{first.intro.summary}</p>
          <p className="muted">Do them in any order. Each one gets its own folder.</p>
          <ul className="projects">
            {lesson.projects.map((p) => (
              <li key={p.id} className="card">
                <div className="card-main">
                  <strong>{p.title}</strong>
                  <span className="muted">
                    {p.intro.youWillBuild} About {p.estMinutes} min · {p.steps.length} steps
                  </span>
                  {p.requestNote && <span className="muted">{p.requestNote}</span>}
                  {!sample && <ConfidenceBadge confidence={p.confidence} compact />}
                  <Notes project={p} />
                  {confirming === p.id && confirm(p)}
                </div>
                <div className="card-actions">
                  <button className="primary" onClick={() => start(p)}>
                    Start
                  </button>
                </div>
              </li>
            ))}
            {pending.map((title, i) => (
              <li key={i} className="card pending">
                <div className="card-main">
                  <strong>{title}</strong>
                  <span className="muted">
                    <span className="spinner" aria-hidden="true" /> Still building{background ? ` (${background.percent}%)` : ''}…
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <label className="check skipping">
        <input type="checkbox" checked={skipping} onChange={(e) => setSkipping(e.target.checked)} /> Enable skipping
        <span className="muted small block">Jump between steps with the progress bar, a step number, or Back and Skip. Can’t be changed after you start.</span>
      </label>
      {hasQuestions && <QuestionOptions value={settings} onChange={setSettings} />}

      {project &&
        (confirming ? (
          confirm(project)
        ) : (
          <button className="primary large" ref={focusInPlace} onClick={() => start(project)}>
            Start lesson
          </button>
        ))}

      {lesson.source.kind === 'youtube' && <Rebuild lesson={lesson} />}
      <p>
        <button className="link" onClick={() => send({ type: 'home' })}>
          ← Home
        </button>
      </p>
    </main>
  );
}

/**
 * Says when nothing checked a lesson's code: as a warning when it was built without its language,
 * and in a line for a language that has no check.
 */
function CodeNotice({ lesson }: { lesson: Lesson }) {
  const all = (key: 'missing' | 'unchecked') => [...new Set(lesson.projects.flatMap((p) => p.confidence[key] ?? []))];
  const missing = all('missing');
  const others = all('unchecked').filter((l) => !missing.includes(l));
  return (
    <>
      {missing.length > 0 && (
        <p className="note bad">
          <strong>⚠ Nothing checked this lesson’s {languageNames(missing)} code for mistakes,</strong> because it was built without {languageNames(missing)}. If something doesn’t work, the mistake may be the lesson’s, not yours.
          {lesson.source.kind === 'youtube' && (
            <>
              {' '}
              <button className="link" onClick={() => send({ type: 'rebuild', useAudio: false })}>
                Get {languageNames(missing)} and build the lesson again
              </button>
            </>
          )}
        </p>
      )}
      {others.length > 0 && <p className="muted small">Nothing checked the {languageNames(others)} code for mistakes, so it can have some.</p>}
    </>
  );
}

/** The intro text, objectives, prerequisites, time and notes of one project. */
function ProjectDetails({ project }: { project: Project }) {
  const { intro } = project;
  return (
    <>
      <p>{intro.summary}</p>
      <h2>You’ll build</h2>
      <p>{intro.youWillBuild}</p>
      <h2>You’ll practice</h2>
      <ul>
        {intro.objectives.map((o, i) => (
          <li key={i}>{o}</li>
        ))}
      </ul>
      {intro.prerequisites.length > 0 && (
        <>
          <h2>Before you start</h2>
          <ul>
            {intro.prerequisites.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </>
      )}
      <p className="facts">
        About {project.estMinutes} minutes · {project.steps.length} steps · {project.files.map((f) => f.path).join(', ')}
      </p>
      <Notes project={project} />
    </>
  );
}

/** What a project's lesson had to guess, and what's missing in it, folded up. */
function Notes({ project, title = 'Notes: what was guessed or is missing' }: { project: Project; title?: string }) {
  if (!project.warnings?.length) return null;
  return (
    <details className="notes">
      <summary>
        {title} ({project.warnings.length})
      </summary>
      <ul>
        {project.warnings.map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    </details>
  );
}

/** A concept lesson's intro: the topics with their times, what you'll practice, and the counts. */
function ConceptDetails({ lesson, project }: { lesson: Lesson; project: Project }) {
  const { intro } = project;
  const videoId = lessonVideoId(lesson);
  const questions = project.steps.filter((s) => s.type === 'question').length;
  const codeSteps = project.steps.filter(isCodeStep).length;
  return (
    <>
      <p>{intro.summary}</p>
      {!!project.topics?.length && (
        <>
          <h2>You’ll learn</h2>
          <ul className="topics">
            {project.topics.map((t) => (
              <li key={t.id}>
                {t.title}
                {t.timestamp !== undefined &&
                  (videoId ? (
                    <>
                      {' · '}
                      <button className="link" onClick={() => send({ type: 'openVideo', seconds: Math.max(0, t.timestamp! - 5) })}>
                        ▶ {formatTime(t.timestamp)}
                      </button>
                    </>
                  ) : (
                    <span className="muted"> · {formatTime(t.timestamp)} in the video</span>
                  ))}
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>You’ll practice</h2>
      <ul>
        {intro.objectives.map((o, i) => (
          <li key={i}>{o}</li>
        ))}
      </ul>
      {intro.prerequisites.length > 0 && (
        <>
          <h2>Before you start</h2>
          <ul>
            {intro.prerequisites.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </>
      )}
      <p className="facts">
        About {project.estMinutes} minutes · {plural(questions, 'question')} · {plural(codeSteps, 'code step')}
        {project.files.length > 0 && ` · ${project.files.map((f) => f.path).join(', ')}`}
      </p>
      <Notes project={project} title="Notes about the example code" />
    </>
  );
}

/**
 * What was checked in a concept lesson: its questions against the video, and, when the screen was
 * read, how well the example code matches it.
 */
function ConceptChecks({ project }: { project: Project }) {
  const c = project.questionChecks;
  const screen = project.confidence.method === 'screen' ? project.confidence.overall : undefined;
  if (!c && screen === undefined) return null;
  const fixed = c && [c.rewritten && `${c.rewritten} rewritten`, c.dropped && `${c.dropped} dropped`].filter(Boolean).join(', ');
  return (
    <div className="confidence">
      {c && (
        <span className={`badge ${c.agreed >= c.questions && c.quoted >= c.questions ? 'high' : 'medium'}`}>
          {plural(c.questions, 'question')} checked: {c.quoted} found in the video, {c.agreed} confirmed by a second answer
          {fixed ? ` (${fixed})` : ''}
        </span>
      )}
      {c && (
        <details>
          <summary>What does this mean?</summary>
          <ul>
            <li>Each question names the words of the video it’s based on; {c.quoted} of them were found in the transcript.</li>
            <li>A second Claude answered every question without the answer key; on {c.agreed}, its answer matched the key.</li>
            {!!c.rewritten && <li>{plural(c.rewritten, 'question')} failed a check and {c.rewritten === 1 ? 'was' : 'were'} rewritten, then checked again.</li>}
            {!!c.dropped && <li>{plural(c.dropped, 'question')} still failed and {c.dropped === 1 ? 'was' : 'were'} left out.</li>}
          </ul>
        </details>
      )}
      {screen !== undefined && <p className="muted small">The example code matches the code on the video’s screen: {screen}%.</p>}
    </div>
  );
}

/**
 * The confidence badge: "Matches the code on screen: 92% (86% of lines were visible)" when
 * measured, "Estimate: 74%" otherwise, colored by level, with the breakdown underneath.
 */
export function ConfidenceBadge({ confidence, compact }: { confidence: Confidence; compact?: boolean }) {
  const { overall, method, lines, captionNames, checksPassed, unchecked } = confidence;
  const level = overall >= 85 ? 'high' : overall >= 60 ? 'medium' : 'low';
  const total = lines.matched + lines.differs + lines.unseen;
  const visible = total ? Math.round(((lines.matched + lines.differs) / total) * 100) : 0;
  const label = method === 'screen' ? `Matches the code on screen: ${overall}% (${visible}% of lines were visible)` : `Estimate: ${overall}% (no screen check)`;
  const parts =
    method === 'screen'
      ? [
          `${lines.matched} lines match the video’s screen`,
          `${lines.differs} lines look different on screen (counted as wrong)`,
          `${lines.unseen} lines were never visible, so they get the estimate (${captionNames}% of code names were said aloud)`,
        ]
      : [`${captionNames}% of the code’s names were said aloud in the video`];
  if (!checksPassed) parts.push('The code failed its checks, so the score is capped at 50%');
  else parts.push(unchecked?.length ? `Nothing checked the ${languageNames(unchecked)} code for mistakes` : 'The code passed its checks');
  if (compact) return <span className={`badge small ${level}`} title={parts.join('\n')}>{method === 'screen' ? `${overall}% match` : `Estimate ${overall}%`}</span>;
  return (
    <div className="confidence">
      <span className={`badge ${level}`} title={parts.join('\n')}>
        {label}
      </span>
      <details>
        <summary>What does this mean?</summary>
        <p className="muted">
          {method === 'screen'
            ? 'Every line of the lesson was compared with the code shown in the video.'
            : 'The video’s screen wasn’t checked, so this is an estimate based on what was said.'}
        </p>
        <ul>
          {parts.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/** "Rebuild using the audio" for lessons built from YouTube captions, and "Rebuild it with Claude". */
function Rebuild({ lesson }: { lesson: Lesson }) {
  const usedSpeech = lesson.projects.some((p) => p.build.evidence.includes('speech'));
  return (
    <p className="muted small rebuild">
      Lesson looks wrong?{' '}
      {!usedSpeech && (
        <>
          <button className="link" onClick={() => send({ type: 'rebuild', useAudio: true })}>
            Rebuild using the audio
          </button>{' '}
          (turns the speech into text first, which is more accurate than captions) or{' '}
        </>
      )}
      <button className="link" onClick={() => send({ type: 'rebuild', useAudio: false })}>
        rebuild it with Claude
      </button>
      .
    </p>
  );
}
