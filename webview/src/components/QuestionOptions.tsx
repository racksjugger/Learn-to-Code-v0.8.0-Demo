import { useEffect, useRef, useState } from 'react';
import type { QuestionSettings } from '../../../shared/progress';
import { parseTries } from '../homeInput';

/** The Questions settings on a lesson's intro: tries before the answer is revealed, and Allow hints. */
export function QuestionOptions({ value, onChange }: { value: QuestionSettings; onChange(next: QuestionSettings): void }) {
  return (
    <fieldset className="question-options">
      <legend>Questions</legend>
      <TriesBox value={value.tries} onChange={(tries) => onChange({ ...value, tries })} />
      <label className="check">
        <input type="checkbox" checked={value.hints} onChange={(e) => onChange({ ...value, hints: e.target.checked })} /> Allow hints
      </label>
    </fieldset>
  );
}

/**
 * Tries before a question's answer is revealed: a whole number from 1 to 99, saved on Enter or on leaving the box; or
 * Unlimited tries, which empties the box, and puts the last number back (2 if none) when it's unticked.
 */
function TriesBox({ value, onChange }: { value: number | 'unlimited'; onChange(tries: number | 'unlimited'): void }) {
  const unlimited = value === 'unlimited';
  const last = useRef(unlimited ? 2 : value); // the number that unticking Unlimited tries puts back
  const [text, setText] = useState(unlimited ? '' : String(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (value !== 'unlimited') last.current = value;
    setText(value === 'unlimited' ? '' : String(value));
    setBad(false);
  }, [value]);

  /** Saves the typed number, or marks the box when it isn't a whole number from 1 to 99. */
  const commit = () => {
    if (unlimited) return;
    const n = parseTries(text);
    if (n === undefined) return setBad(true);
    setBad(false);
    setText(String(n));
    last.current = n;
    if (n !== value) onChange(n);
  };
  return (
    <div className="field tries">
      <div className="row left">
        <label htmlFor="tries">Tries before answer revealed</label>
        <input
          id="tries"
          type="text"
          inputMode="numeric"
          size={3}
          maxLength={3}
          value={text}
          disabled={unlimited}
          aria-invalid={bad}
          aria-describedby="tries-help"
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            commit();
          }}
        />
        <label className="radio">
          <input type="checkbox" checked={unlimited} onChange={(e) => onChange(e.target.checked ? 'unlimited' : (parseTries(text) ?? last.current))} /> Unlimited tries
        </label>
      </div>
      <p id="tries-help" className={`muted small${bad ? ' bad' : ''}`} aria-live="polite">
        {bad ? 'Enter a whole number from 1 to 99.' : unlimited ? 'Keep trying until it’s right. The answer is never revealed.' : 'After that many wrong answers, the answer is revealed.'}
      </p>
    </div>
  );
}
