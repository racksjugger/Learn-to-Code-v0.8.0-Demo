import { useMemo, useRef, useState } from 'react';
import { checkTyped } from '../../../shared/codeCheck';
import { indentUnitOf, mainLanguage, runLanguage } from '../../../shared/languages';
import type { Lesson, Project, Step, Topic } from '../../../shared/lesson';
import { formatTime, lessonVideoId, type BuildStatus } from '../../../shared/messages';
import { questionSettings, stepResult, type Progress } from '../../../shared/progress';
import { filledLines, isCodeStep, stepContext } from '../../../shared/replay';
import { mainHtmlFile } from '../../../shared/visible';
import { QuestionCard } from '../components/Question';
import { ReferenceCode } from '../editor/ReferenceCode';
import { TypingEditor, type TypingEditorHandle } from '../editor/TypingEditor';
import { Progress as ProgressBar } from '../Progress';
import { send } from '../vscode';

type Feedback = { kind: 'pass' | 'fail' | 'info'; text: string } | null;
type Props = {
  lesson: Lesson;
  progress: Progress;
  pending: string[];
  background?: BuildStatus;
  previewOpen: boolean;
  onChecked(stepId: number, ok: boolean): void; // a check of typed code, or an answer to a question
  onHint(stepId: number): void;
  onShown(stepId: number): void; // a question's answer was shown because its tries ran out
  onPassed(wait?: number): void; // wait: how many milliseconds the step goes on showing
  onJump(target: number): void;
  onProject(id: string): void;
  onSaveExit(): void;
};

const MOD_KEY = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';

/**
 * The lesson: the header (the lesson's name, then the step count and buttons, then progress: a scrubber when skipping
 * is on), then the current step: a code step's card, editor and Check; a learn card; or a
 * question.
 */
export function LessonScreen({ lesson, progress, pending, background, previewOpen, onChecked, onHint, onShown, onPassed, onJump, onProject, onSaveExit }: Props) {
  const project = lesson.projects.find((p) => p.id === progress.currentProject) ?? lesson.projects[0];
  const at = progress.projects[project.id];
  const index = Math.min(at?.index ?? 0, project.steps.length - 1);
  const step = project.steps[index];
  const skipped = at?.skipped.length ?? 0;
  const multi = lesson.projects.length > 1 || pending.length > 0;
  const firstVisible = project.steps.findIndex((s) => s.id === project.firstVisibleStep);
  const canRun = !!runLanguage(project) && project.steps.slice(0, index).some(isCodeStep);
  const canPreview = !!mainHtmlFile(project.files) && (firstVisible >= 0 ? index > firstVisible : index > 0);

  return (
    <main className="lesson">
      <header className="lesson-top">
        <h1 className="lesson-title" title={lesson.title}>
          {lesson.title}
        </h1>
        <div className="lesson-bar">
          <div className="lesson-heading">
            {multi && (
              <label className="project-menu">
                <span className="sr-only">Project</span>
                <select value={project.id} onChange={(e) => onProject(e.target.value)}>
                  {lesson.projects.map((p, i) => (
                    <option key={p.id} value={p.id}>
                      Project {i + 1} of {lesson.projects.length + pending.length}: {p.title}
                      {progress.projects[p.id]?.completedAt ? ' ✓' : ''}
                    </option>
                  ))}
                  {pending.map((title, i) => (
                    <option key={i} disabled>
                      {title} (still building)
                    </option>
                  ))}
                </select>
              </label>
            )}
            <span className="muted">
              Step {index + 1} of {project.steps.length}
              {skipped > 0 && ` · ${skipped} skipped`}
            </span>
          </div>
          <div className="lesson-tools">
            {(canPreview || previewOpen) && (
              <button className="secondary" onClick={() => send({ type: previewOpen ? 'closePreview' : 'showPreview' })}>
                {previewOpen ? 'Close preview' : 'Show preview'}
              </button>
            )}
            {canRun && (
              <button className="secondary" title="Runs the code of the steps you’ve finished, in a terminal" onClick={() => send({ type: 'run' })}>
                Run
              </button>
            )}
            <button className="secondary" onClick={onSaveExit}>
              Save &amp; exit
            </button>
          </div>
        </div>
        {progress.skipping ? (
          <SkipControls steps={project.steps} topics={project.topics} index={index} onJump={onJump} />
        ) : (
          <ProgressBar percent={(index / project.steps.length) * 100} label="Lesson progress" />
        )}
        {background && pending.length > 0 && (
          <p className="muted small">
            Building {pending.length} more mini lesson{pending.length === 1 ? '' : 's'}… {background.percent}%
          </p>
        )}
      </header>
      {step.type === 'question' ? (
        <QuestionStep
          key={`${project.id}:${index}`}
          lesson={lesson}
          project={project}
          step={step}
          progress={progress}
          onChecked={onChecked}
          onHint={onHint}
          onShown={onShown}
          onPassed={onPassed}
        />
      ) : (
        <StepView key={`${project.id}:${index}`} lesson={lesson} project={project} index={index} onChecked={onChecked} onPassed={onPassed} />
      )}
    </main>
  );
}

/** A question step, with this lesson's question settings and what has happened on the question so far. */
function QuestionStep({ lesson, project, step, progress, onChecked, onHint, onShown, onPassed }: { lesson: Lesson; project: Project; step: Step; progress: Progress } & Pick<Props, 'onChecked' | 'onHint' | 'onShown' | 'onPassed'>) {
  const takeFocus = useTakeFocus();
  const at = progress.projects[project.id];
  return (
    <QuestionCard
      lessonId={lesson.id}
      step={step}
      title={stepTitle(step, project.topics)}
      language={step.question?.language ?? mainLanguage(project)}
      settings={questionSettings(progress)}
      result={at ? stepResult(at, step.id) : { tries: 0, wrong: 0, hints: 0 }}
      takeFocus={takeFocus}
      watch={
        <p className="watch">
          <VideoLink lesson={lesson} timestamp={step.timestamp} text="Review this part, around" />
        </p>
      }
      onTry={(right) => onChecked(step.id, right)}
      onHint={() => onHint(step.id)}
      onShown={() => onShown(step.id)}
      onContinue={() => onPassed()}
    />
  );
}

/** Returns true if a new step should take focus: not when it was reached with the keyboard on the progress bar or in the project menu, so the arrow keys keep working. */
function useTakeFocus(): boolean {
  const [take] = useState(() => !document.activeElement?.matches('[role="slider"]:focus-visible, select:focus-visible'));
  return take;
}

/** "▶ Watch this part, around 3:12", which opens the video a few seconds earlier; just the time when there's no video link. */
function VideoLink({ lesson, timestamp, text }: { lesson: Lesson; timestamp?: number; text: string }) {
  if (timestamp === undefined) return null;
  if (!lessonVideoId(lesson)) return <span className="muted">Around {formatTime(timestamp)} in the video</span>;
  return (
    <button className="link" onClick={() => send({ type: 'openVideo', seconds: Math.max(0, timestamp - 5) })}>
      ▶ {text} {formatTime(timestamp)}
    </button>
  );
}

/** The scrubber, Go to step box, and Back and Skip buttons shown when skipping is on. */
function SkipControls({ steps, topics, index, onJump }: { steps: Step[]; topics?: Topic[]; index: number; onJump(target: number): void }) {
  const [typed, setTyped] = useState('');
  const go = () => {
    const n = Number(typed);
    if (Number.isInteger(n) && n >= 1 && n <= steps.length && n - 1 !== index) onJump(n - 1);
    setTyped('');
  };
  return (
    <div className="skip-controls">
      <Scrubber steps={steps} topics={topics} index={index} onJump={onJump} />
      <div className="skip-buttons">
        <button className="secondary" disabled={index === 0} onClick={() => onJump(index - 1)}>
          ← Back
        </button>
        <form
          className="goto"
          onSubmit={(e) => {
            e.preventDefault();
            go();
          }}
        >
          <label>
            Go to step{' '}
            <input type="number" min={1} max={steps.length} value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={`Step number, 1 to ${steps.length}`} />
          </label>
          <button className="secondary" type="submit" disabled={!typed}>
            Go
          </button>
        </form>
        <button key={index + 1 >= steps.length ? 'end' : 'skip'} className="secondary" onClick={() => onJump(index + 1)}>
          {index + 1 >= steps.length ? 'Skip to the end' : 'Skip →'}
        </button>
      </div>
    </div>
  );
}

/**
 * A progress bar you can click or drag to jump to a step. While dragging, the knob follows the
 * pointer and the tooltip names the step under it; on release the knob slides onto that step and the lesson jumps there.
 */
function Scrubber({ steps, topics, index, onJump }: { steps: Step[]; topics?: Topic[]; index: number; onJump(target: number): void }) {
  const bar = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null); // the pointer's place along the bar (0–1) while dragging
  /** Returns where a pointer is along the bar, from 0 to 1. */
  const placeAt = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    return r.width ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0;
  };
  /** Returns the step at a place along the bar. */
  const stepOf = (place: number) => Math.min(steps.length - 1, Math.floor(place * steps.length));
  /** Returns the middle of a step's part of the bar. */
  const middle = (step: number) => (step + 0.5) / steps.length;
  const knob = drag ?? middle(index);
  const shown = drag !== null ? stepOf(drag) : hover;
  const tipAt = drag ?? (shown !== null ? middle(shown) : 0);
  return (
    <div
      className={`scrubber${drag !== null ? ' dragging' : ''}`}
      ref={bar}
      role="slider"
      tabIndex={0}
      aria-label="Lesson progress. Use the arrow keys, or click or drag, to jump to a step"
      aria-valuemin={1}
      aria-valuemax={steps.length}
      aria-valuenow={index + 1}
      aria-valuetext={`Step ${index + 1}: ${stepTitle(steps[index], topics)}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        bar.current!.setPointerCapture(e.pointerId);
        setDrag(placeAt(e.clientX));
      }}
      onPointerMove={(e) => {
        const place = placeAt(e.clientX);
        if (drag !== null) setDrag(place);
        else setHover(stepOf(place));
      }}
      onPointerUp={(e) => {
        if (drag === null) return;
        const target = stepOf(placeAt(e.clientX));
        setDrag(null);
        setHover(target);
        if (target !== index) onJump(target); // same render as setDrag(null), so the knob slides from the pointer to the step
      }}
      onPointerCancel={() => setDrag(null)}
      onPointerLeave={() => drag === null && setHover(null)}
      onKeyDown={(e) => {
        const target = { ArrowRight: index + 1, ArrowUp: index + 1, ArrowLeft: index - 1, ArrowDown: index - 1, Home: 0, End: steps.length - 1 }[e.key];
        if (target === undefined) return;
        e.preventDefault();
        const clamped = Math.max(0, Math.min(steps.length - 1, target));
        if (clamped !== index) onJump(clamped);
      }}
    >
      <div className="scrubber-fill" style={{ width: `${knob * 100}%` }} />
      <div className="scrubber-knob" style={{ left: `${knob * 100}%` }} />
      {shown !== null && (
        <div className="scrubber-tip" style={{ left: `${tipAt * 100}%`, transform: `translateX(${tipAt * -100}%)` }}>
          Step {shown + 1}: {stepTitle(steps[shown], topics)}
        </div>
      )}
    </div>
  );
}

/**
 * One code, learn or explain step: the step card (explanation, code to type, video link, notes; a learn card's "Heads
 * up"), then the typing editor and Check, or Continue.
 */
function StepView({ lesson, project, index, onChecked, onPassed }: { lesson: Lesson; project: Project; index: number; onChecked(stepId: number, ok: boolean): void; onPassed(wait?: number): void }) {
  const step = project.steps[index];
  const language = project.files.find((f) => f.path === step.file)?.language ?? '';
  const context = useMemo(() => (isCodeStep(step) ? { ...stepContext(project.steps, index), filled: filledLines(project.steps, index) } : null), [project, index, step]);
  const editor = useRef<TypingEditorHandle>(null);
  const passed = useRef(false);
  const counted = useRef(context?.current.join('\n') ?? ''); // the last text that was counted: checking it again, or before typing, isn't one more mistake
  const [feedback, setFeedback] = useState<Feedback>(null);
  const takeFocus = useTakeFocus();
  // A topic's "Heads up" note goes on its learn card, the topic's first step.
  const note = step.type === 'explain' && step.topic !== undefined && project.steps.find((s) => s.topic === step.topic) === step ? project.topics?.find((t) => t.id === step.topic)?.note : undefined;

  /** Checks the typed code: a match moves to the next step, a mismatch marks the first wrong character. */
  const check = () => {
    if (passed.current || !editor.current) return;
    const typed = editor.current.typed();
    const result = checkTyped(typed, step.code ?? '', language);
    if (result.ok || (typed.trim() && typed !== counted.current)) onChecked(step.id, result.ok);
    counted.current = typed;
    if (!result.ok) {
      editor.current.markError(result.offset);
      setFeedback({ kind: 'fail', text: result.message });
      return;
    }
    passed.current = true;
    setFeedback({ kind: 'pass', text: result.lenient ? 'Correct! Small differences in style, such as spacing, are fine.' : 'Correct! Nice work.' });
    onPassed(result.lenient ? 1600 : 800);
  };

  /** Explains why an edit was blocked: pasting/dropping, or typing outside the highlighted lines. */
  const blocked = (reason: 'paste' | 'locked') =>
    setFeedback({
      kind: 'info',
      text: reason === 'paste' ? 'Pasting is turned off here. Typing the code yourself is how it sticks!' : 'Type on the highlighted lines. The rest of the file is already done.',
    });

  return (
    <>
      <section className="step-card" aria-labelledby="step-title">
        <h2 id="step-title">{stepTitle(step, project.topics)}</h2>
        <p className="explanation">{step.explanation}</p>
        {note && (
          <p className="note">
            <strong>Heads up:</strong> {sentence(note)}
          </p>
        )}
        {step.code && <ReferenceCode code={step.code} language={language} />}
        {!!step.differs?.length && (
          <div className="warning">
            {step.differs.map((d, i) => (
              <p key={i}>
                ⚠ The video shows <code>{d.screen}</code> here.
              </p>
            ))}
            <p>
              <VideoLink lesson={lesson} timestamp={step.timestamp} text="Check at" />
            </p>
          </div>
        )}
        {!step.differs?.length && step.note && <p className="hint muted">Guessed: {sentence(step.note)}</p>}
        {!step.differs?.length && (
          <p className="watch">
            <VideoLink lesson={lesson} timestamp={step.timestamp} text="Watch this part, around" />
          </p>
        )}
      </section>

      {context ? (
        <>
          <div className="editor-label">
            <span className="file-name">{step.file}</span>
            <span className="muted">Type the new code on the highlighted lines</span>
          </div>
          <TypingEditor
            key={step.id}
            ref={editor}
            before={context.before}
            current={context.current}
            after={context.after}
            filled={context.filled}
            indent={/^[ \t]*/.exec(step.code ?? '')![0]}
            unit={indentUnitOf(project.finalProject[step.file!] ?? '', language)}
            language={language}
            autoFocus={takeFocus}
            onCheck={check}
            onBlocked={blocked}
            onEdit={() => setFeedback((f) => (f?.kind === 'pass' ? f : null))}
          />
          <div className="check-row">
            <button className="primary" onClick={check}>
              Check
            </button>
            <span className="muted hint">or press {MOD_KEY}+Enter</span>
            <p className={`feedback ${feedback?.kind ?? ''}`} role="status" aria-live="polite">
              {feedback?.text}
            </p>
          </div>
        </>
      ) : (
        <div className="check-row">
          <button className="primary" autoFocus={takeFocus} onClick={() => onPassed()}>
            Continue
          </button>
        </div>
      )}
    </>
  );
}

/** Turns a short phrase from Claude ("class name not said aloud") into a sentence. */
function sentence(text: string): string {
  const t = text.trim();
  return t ? `${t[0].toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : '';
}

/** A short heading for a step, based on what it asks the learner to do: "Add to style.css", "Learn: Flex direction"… */
export function stepTitle(step: Step, topics?: Topic[]): string {
  const topic = step.topic === undefined ? undefined : topics?.find((t) => t.id === step.topic)?.title;
  if (step.type === 'new_file') return `Create ${step.file}`;
  if (step.type === 'add') return `Add to ${step.file}`;
  if (step.type === 'edit') return `Change ${step.file}`;
  if (step.type === 'question') return topic ? `Question: ${topic}` : 'Question';
  return topic ? `Learn: ${topic}` : 'Take a look';
}
