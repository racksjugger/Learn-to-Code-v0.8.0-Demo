// A question step: multiple choice is checked here, a short answer by Claude. Wrong
// answers use up tries; when they run out, the answer is shown. Hint, when the lesson allows hints.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { indentUnitOf } from '../../../shared/languages';
import type { ChoiceQuestion, Language, ShortQuestion, Step } from '../../../shared/lesson';
import { triesLeft, type QuestionSettings, type StepResult } from '../../../shared/progress';
import { lostFocus, nextIndex } from '../homeInput';
import { ReferenceCode } from '../editor/ReferenceCode';
import { TypingEditor, type TypingEditorHandle } from '../editor/TypingEditor';
import { shuffled } from '../shuffle';
import { checkAnswer } from '../vscode';

type Phase = 'asking' | 'checking' | 'right' | 'shown';
type Feedback = { kind: 'pass' | 'fail' | 'info'; text: string } | null;

export type QuestionProps = {
  lessonId: string;
  step: Step;
  title: string;
  language: Language; // of the question's code and of code answers
  settings: QuestionSettings;
  result: StepResult; // what happened on this question so far, from progress.json
  takeFocus: boolean;
  watch: ReactNode; // the link to this part of the video
  onTry(right: boolean): void;
  onHint(): void;
  onShown(): void;
  onContinue(): void;
};

/** Shows a question step: multiple choice or a short answer. */
export function QuestionCard(props: QuestionProps) {
  const q = props.step.question;
  if (q?.kind === 'choice') return <ChoiceCard {...props} question={q} />;
  if (q?.kind === 'short') return <ShortCard {...props} question={q} />;
  return null;
}

/** Says where a question stands when it opens again: answered right, answer shown, or still being asked. */
function startPhase(result: StepResult): Phase {
  if (result.shown) return 'shown';
  return result.tries > result.wrong ? 'right' : 'asking';
}

/** The state every question shares: where it stands, its feedback line, and recording an answer. */
function useQuestion(props: QuestionProps) {
  const [phase, setPhase] = useState<Phase>(() => startPhase(props.result));
  const [feedback, setFeedback] = useState<Feedback>(null);
  /** Records an answer, then shows it was right, shows the answer when the tries have run out, or asks again. */
  const answered = (right: boolean, text: string) => {
    props.onTry(right);
    if (right) {
      setPhase('right');
      setFeedback({ kind: 'pass', text: text || 'Right!' });
    } else if (triesLeft(props.settings, { ...props.result, wrong: props.result.wrong + 1 }) === 0) {
      props.onShown();
      setPhase('shown');
      setFeedback({ kind: 'fail', text });
    } else {
      setPhase('asking');
      setFeedback({ kind: 'fail', text });
    }
  };
  return { phase, setPhase, feedback, setFeedback, answered, done: phase === 'right' || phase === 'shown' };
}

type Shared = ReturnType<typeof useQuestion>;

/** A multiple-choice question: pick an option (click, or keys 1–9), then Check. Wrong options are crossed out with why. */
function ChoiceCard(props: QuestionProps & { question: ChoiceQuestion }) {
  const { question: q } = props;
  const s = useQuestion(props);
  const order = useMemo(() => shuffled(q.options.length, `${props.lessonId}:${props.step.id}`), [q.options.length, props.lessonId, props.step.id]);
  const [picked, setPicked] = useState<number | null>(null);
  const [crossed, setCrossed] = useState<number[]>([]);

  /** Checks the picked option. */
  const check = () => {
    if (s.done || picked === null) return;
    const right = picked === q.answer;
    if (!right) {
      setCrossed((c) => [...c, picked]); // its "why" shows under it
      setPicked(null);
    }
    const lastTry = triesLeft(props.settings, { ...props.result, wrong: props.result.wrong + 1 }) === 0;
    s.answered(right, right ? '' : lastTry ? 'Not quite.' : 'Not quite. Try again.');
  };

  // Keys 1–9 pick an option and move focus to it. Enter checks the picked option; on another option, Enter picks that
  // one instead (the button's own click). Other buttons and text boxes handle their keys themselves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (s.done || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.dialog')) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, .cm-editor')) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= order.length) {
        e.preventDefault();
        const i = order[n - 1];
        if (crossed.includes(i)) return;
        setPicked(i);
        document.querySelector<HTMLElement>(`.choice[data-option="${i}"]`)?.focus();
      } else if (e.key === 'Enter' && picked !== null) {
        const option = target?.closest<HTMLElement>('.choice');
        if (option ? Number(option.dataset.option) !== picked : target?.closest('button, a, summary')) return;
        e.preventDefault();
        check();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // A wrong option can't be picked again, which takes the focus from it: the next answer starts at the first one left.
  useEffect(() => {
    if (crossed.length && !s.done && lostFocus()) document.querySelector<HTMLElement>('.choice:not(:disabled)')?.focus();
  }, [crossed, s.done]);

  /** Picks the next or previous option that's left with the arrow keys, as in any group of radio buttons. */
  const onArrow = (e: ReactKeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || s.done) return;
    const left = order.filter((i) => !crossed.includes(i));
    const to = nextIndex(e.key, left.indexOf(Number((e.target as HTMLElement).closest<HTMLElement>('.choice')?.dataset.option)), left.length);
    if (to === undefined) return;
    e.preventDefault();
    setPicked(left[to]);
    document.querySelector<HTMLElement>(`.choice[data-option="${left[to]}"]`)?.focus();
  };

  return (
    <QuestionFrame props={props} s={s} canCheck={picked !== null} onCheck={check} answer={<strong>{q.options[q.answer].text}</strong>}>
      <div className="choices" role="radiogroup" aria-label="Answers" onKeyDown={onArrow}>
        {order.map((i, n) => {
          const isCrossed = crossed.includes(i);
          const isRight = s.done && i === q.answer;
          return (
            <button
              key={i}
              data-option={i}
              role="radio"
              aria-checked={picked === i}
              disabled={s.done || isCrossed}
              autoFocus={props.takeFocus && n === 0 && !s.done}
              className={`choice${picked === i ? ' picked' : ''}${isCrossed ? ' crossed' : ''}${isRight ? ' right' : ''}`}
              onClick={() => setPicked(i)}
            >
              <span className="choice-key" aria-hidden="true">
                {n + 1}
              </span>
              <span className="choice-text">
                <span className="choice-label">{q.options[i].text}</span>
                {isCrossed && <span className="choice-why">{q.options[i].why}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </QuestionFrame>
  );
}

/** A short-answer question: type a word, a name or one line of code, and Claude checks it. Pasting is blocked. */
function ShortCard(props: QuestionProps & { question: ShortQuestion }) {
  const { question: q } = props;
  const s = useQuestion(props);
  const [text, setText] = useState('');
  const [offline, setOffline] = useState<string | undefined>();
  const editor = useRef<TypingEditorHandle>(null);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  const code = q.answerType === 'code';
  // After a wrong answer, the next one can be typed at once: Check, turned off meanwhile, may have had the focus.
  useEffect(() => {
    if (s.phase === 'asking' && s.feedback?.kind === 'fail' && lostFocus()) (code ? editor : input).current?.focus();
  }, [s.phase]);

  /** Sends the answer to be checked and shows the verdict (unless the learner has moved to another step meanwhile). */
  const check = async () => {
    if (s.phase !== 'asking') return;
    const answer = (code ? (editor.current?.typed() ?? '') : text).trim();
    if (!answer) return s.setFeedback({ kind: 'info', text: 'Type your answer first, then press Check.' });
    s.setPhase('checking');
    s.setFeedback(null);
    setOffline(undefined);
    const verdict = await checkAnswer(props.step.id, answer, q, props.language);
    if (!mounted.current) return;
    setOffline(verdict.offline);
    s.answered(verdict.right, verdict.feedback.trim() || (verdict.right ? '' : 'Not quite.'));
  };
  const blocked = () => s.setFeedback({ kind: 'info', text: 'Pasting is turned off here. Typing your answer yourself is how it sticks!' });

  return (
    <QuestionFrame props={props} s={s} canCheck onCheck={check} answer={code ? <code>{q.accepted[0]}</code> : <strong>{q.accepted[0]}</strong>}>
      {code ? (
        <TypingEditor
          ref={editor}
          answer
          before={[]}
          current={[]}
          after={[]}
          indent=""
          unit={indentUnitOf(q.code ?? '', props.language)}
          language={props.language}
          autoFocus={props.takeFocus && !s.done}
          onCheck={() => void check()}
          onBlocked={blocked}
          onEdit={() => s.setFeedback((f) => (f?.kind === 'info' ? null : f))}
        />
      ) : (
        <input
          ref={input}
          className="answer-input"
          type="text"
          value={text}
          disabled={s.done}
          readOnly={s.phase === 'checking'} // which, unlike disabled, keeps the focus
          autoFocus={props.takeFocus && !s.done}
          aria-label="Your answer"
          placeholder="Type your answer"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => (e.preventDefault(), blocked())}
          onDrop={(e) => (e.preventDefault(), blocked())}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            void check();
          }}
        />
      )}
      {code && !s.done && <p className="muted small">Press Ctrl+Enter or Check when you’re done.</p>}
      {offline && <p className="muted small">Claude couldn’t check this answer ({offline}), so it was checked on this computer.</p>}
    </QuestionFrame>
  );
}

/**
 * What every question shows around its answer box: the title, question and code, the hint, Check with the tries left
 * (or Continue once it's over), the feedback, and the explanation with the answer when it was shown.
 */
function QuestionFrame({ props, s, canCheck, onCheck, answer, children }: { props: QuestionProps; s: Shared; canCheck: boolean; onCheck(): void; answer: ReactNode; children: ReactNode }) {
  const { step, settings, result } = props;
  const q = step.question!;
  const left = triesLeft(settings, result);
  const hintShown = result.hints > 0;
  // The Hint button is gone once it's used, and the focus with it: back to the answer.
  useEffect(() => {
    if (hintShown && !s.done && lostFocus()) (document.querySelector<HTMLElement>('.choice.picked') ?? document.querySelector<HTMLElement>('.choice:not(:disabled), .answer-input, .question-card .cm-content'))?.focus();
  }, [hintShown]);
  return (
    <section className="step-card question-card" aria-labelledby="step-title">
      <h2 id="step-title">{props.title}</h2>
      <p className="question-prompt">{q.prompt}</p>
      {q.code && <ReferenceCode code={q.code} language={props.language} label="Code for this question" />}
      {children}
      {hintShown && !s.done && (
        <p className="hint-box" role="status">
          <strong>Hint:</strong> {q.hint}
        </p>
      )}
      <div className="check-row">
        {s.done ? (
          <button className="primary" autoFocus onClick={props.onContinue}>
            Continue
          </button>
        ) : (
          <>
            <button className="primary" onClick={onCheck} disabled={!canCheck || s.phase === 'checking'}>
              {s.phase === 'checking' ? (
                <>
                  <span className="spinner" aria-hidden="true" /> Checking…
                </>
              ) : (
                'Check'
              )}
            </button>
            {settings.hints && q.hint.trim() && !hintShown && (
              <button className="secondary" onClick={props.onHint}>
                Hint
              </button>
            )}
            {settings.tries !== 'unlimited' && (
              <span className="muted small">
                {left} {left === 1 ? 'try' : 'tries'} left
              </span>
            )}
          </>
        )}
        <p className={`feedback ${s.feedback?.kind ?? ''}`} role="status" aria-live="polite">
          {s.feedback?.text}
        </p>
      </div>
      {s.done && (
        <div className={`explained${s.phase === 'shown' ? ' shown' : ''}`}>
          {s.phase === 'shown' && <p>The answer: {answer}</p>}
          <p>{step.explanation}</p>
        </div>
      )}
      {props.watch}
    </section>
  );
}
