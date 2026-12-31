// One press, one thing: the second click of a double click, or a key that's held down, mustn't also press the button that
// the first one brought up (Continue on the next card, or on an explanation nobody has read yet).

/** Stops the extra presses of a double click on another button, and those of a held Enter. Returns what undoes it. */
export function onePressEach(target: EventTarget): () => void {
  let first: Element | null = null; // the button under the first click of a series
  /** Returns the button or link an event is on. */
  const button = (e: Event) => (e.target as Element | null)?.closest?.('button, a, summary') ?? null;
  /** Keeps an event from doing anything. */
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const onMouse = (e: Event) => {
    const now = button(e);
    const { detail } = e as MouseEvent; // which click of the series; 0 for the keyboard
    if (detail > 1) {
      if (first && now && now !== first) stop(e);
    } else if (e.type === 'mousedown') first = now;
  };
  const onKey = (event: Event) => {
    const e = event as KeyboardEvent;
    if (!e.repeat || e.key !== 'Enter') return;
    const typing = (e.target as Element | null)?.closest?.('.cm-editor, textarea'); // where Enter makes new lines
    if (!typing || e.ctrlKey || e.metaKey) stop(e);
  };
  const events: [string, (e: Event) => void][] = [['mousedown', onMouse], ['click', onMouse], ['keydown', onKey]];
  for (const [name, listener] of events) target.addEventListener(name, listener, true);
  return () => {
    for (const [name, listener] of events) target.removeEventListener(name, listener, true);
  };
}
