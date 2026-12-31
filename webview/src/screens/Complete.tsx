import { runLanguage } from '../../../shared/languages';
import type { Lesson } from '../../../shared/lesson';
import { formatDuration, plural } from '../../../shared/messages';
import { questionStats, unfinishedProjects, type Progress } from '../../../shared/progress';
import { isCodeStep } from '../../../shared/replay';
import { mainHtmlFile } from '../../../shared/visible';
import { send } from '../vscode';

type Props = { lesson: Lesson; progress: Progress; projectId: string; pending: string[]; onProject(id: string): void; onSkipped(): void }; // onSkipped: back to the first skipped step

/**
 * Congratulations: stats including skipped steps, and for a concept lesson how the
 * questions went; Open folder, Open in browser or Run, and Home. With mini lessons: "Calculator done: 3 of 5 projects", then
 * the next project or Home.
 */
export function Complete({ lesson, progress, projectId, pending, onProject, onSkipped }: Props) {
  const project = lesson.projects.find((p) => p.id === projectId)!;
  const stats = progress.projects[projectId];
  const multi = lesson.projects.length > 1 || pending.length > 0;
  const concepts = lesson.kind === 'concepts';
  const left = unfinishedProjects(lesson, progress);
  const done = lesson.projects.length - left.length;
  const skipped = stats?.skipped.length ?? 0;
  const allDone = !left.length && !pending.length;
  const q = questionStats(project, stats);
  const time = formatDuration(Math.max(60, stats?.activeSeconds ?? 0));
  const filledIn = project.steps.some((s) => s.given); // code of parts the learner asked to skip
  const checked = concepts && project.topics?.length ? project.topics.map((t) => t.title) : project.intro.objectives;
  return (
    <main className="complete center narrow">
      <div className="trophy" aria-hidden="true">
        🎉
      </div>
      <h1>{multi ? `${project.title} done: ${done} of ${lesson.projects.length + pending.length} projects` : concepts ? `You finished ${project.title}!` : `You built ${project.title}!`}</h1>
      <p>
        {skipped
          ? `Nice work. You can still do the ${skipped === 1 ? 'step' : 'steps'} you skipped.`
          : concepts
            ? 'You typed the examples and answered the questions yourself.'
            : `You typed ${filledIn ? 'all of your part' : 'every line'} yourself. That’s real coding.`}
      </p>
      <ul className="checklist">
        {checked.map((o, i) => (
          <li key={i}>
            <span aria-hidden="true">✓ </span>
            {o}
          </li>
        ))}
      </ul>
      {q.questions > 0 ? (
        <p className="facts">
          {plural(q.questions, 'question')}: {q.firstTry} right the first time · {plural(q.hints, 'hint')} · {plural(q.shown, 'answer')} shown
          <br />
          {plural(project.steps.filter(isCodeStep).length, 'code step')}
          {skipped ? ` · ${skipped} skipped` : ''} · {time}
        </p>
      ) : (
        <p className="facts">
          {project.steps.length} steps{skipped ? ` (${skipped} skipped)` : ''} · {stats?.checks ?? 0} checks · {stats?.mistakes ?? 0} fixes · {time}
        </p>
      )}
      <div className="row">
        {skipped > 0 && (
          <button className="secondary" onClick={onSkipped}>
            {skipped === 1 ? 'Go back to the skipped step' : 'Go back to the skipped steps'}
          </button>
        )}
        <button className="secondary" onClick={() => send({ type: 'openFolder' })}>
          Open folder
        </button>
        {mainHtmlFile(project.files) && (
          <button className="secondary" onClick={() => send({ type: 'openInBrowser' })}>
            Open in browser
          </button>
        )}
        {runLanguage(project) && (
          <button className="secondary" onClick={() => send({ type: 'run' })}>
            Run your program
          </button>
        )}
        {!left.length && (
          <button className="primary" autoFocus onClick={() => send({ type: 'home' })}>
            Home
          </button>
        )}
      </div>
      {multi && left.length > 0 && (
        <div className="next-projects">
          <h2>Next project</h2>
          <div className="row">
            {left.map((p, i) => (
              <button key={p.id} className={i === 0 ? 'primary' : 'secondary'} autoFocus={i === 0} onClick={() => onProject(p.id)}>
                {p.title}
              </button>
            ))}
            <button className="secondary" onClick={() => send({ type: 'home' })}>
              Home
            </button>
          </div>
        </div>
      )}
      {multi && pending.length > 0 && <p className="muted">Still building: {pending.join(', ')}.</p>}
      {allDone && multi && <p>That’s every project in this lesson. 🎓</p>}
      {lesson.channel && lesson.source.kind !== 'sample' && <p className="muted">Thanks to {lesson.channel} for the original video.</p>}
    </main>
  );
}
