import { useEffect, useRef, useState, type ReactNode } from 'react';
import { version } from '../../../package.json';
import { MAX_REQUEST, missingSetup, NOT_READY, type BuildOptions, type HomeData, type InstallState, type LessonCard, type SetupItem } from '../../../shared/messages';
import { parseVideoId } from '../../../shared/videoId';
import { Setup } from '../components/Setup';
import { PAGE_SIZE, pageCount, parseMinimum, parsePage } from '../homeInput';
import { send } from '../vscode';

const MODELS = [
  { id: 'opus', label: 'Opus', hint: 'recommended' },
  { id: 'sonnet', label: 'Sonnet', hint: 'fastest' },
  { id: 'haiku', label: 'Haiku', hint: 'cheapest+slowest' },
];
const MINIMUMS = [50, 60, 70, 80, 90];

type Props = { data: HomeData; setup?: SetupItem[]; install?: InstallState; link?: { value: string }; scrollTo?: { value: 'continue' } };

/** Home: the link box, setup, build options, Continue Lesson and Completed Projects. */
export function Home({ data, setup, install, link, scrollTo }: Props) {
  const [url, setUrl] = useState(link?.value ?? '');
  const [options, setOptions] = useState<BuildOptions>(data.options);
  const [flash, setFlash] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const continueHeading = useRef<HTMLHeadingElement>(null);
  // A link sent with Home fills the box (an empty one clears it, after "Type in New URL"), and the box gets focus.
  useEffect(() => {
    if (link) setUrl(link.value);
    input.current?.focus();
  }, [link]);
  // The Open Lesson command opens Home scrolled to Continue Lesson.
  useEffect(() => {
    if (scrollTo) showContinue();
  }, [scrollTo]);
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(false), 1200);
    return () => clearTimeout(timer);
  }, [flash]);
  // Until everything building needs is ready, nothing can be typed in the link box.
  const locked = !!setup && missingSetup(setup).length > 0;
  const wasLocked = useRef(locked);
  useEffect(() => {
    if (wasLocked.current && !locked) input.current?.focus(); // the setup was just completed
    wasLocked.current = locked;
  }, [locked]);
  const videoId = parseVideoId(url);
  const firstRun = !data.active.length && !data.completed.length;

  /** Saves a change to the build options (and checks a newly picked model). */
  const change = (next: BuildOptions, checkModel = false) => {
    setOptions(next);
    send({ type: 'setOptions', options: next });
    if (checkModel && next.model.trim()) send({ type: 'checkModel', model: next.model.trim() });
  };

  /** Open Lesson: scrolls to Continue Lesson, moves focus to its heading, and briefly highlights the section. */
  function showContinue() {
    const heading = continueHeading.current;
    if (!heading) return;
    heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
    heading.focus({ preventScroll: true });
    setFlash(true);
  }

  return (
    <main className="home narrow">
      <h1>
        Learn to Code! <span className="version">v{version}</span>
      </h1>
      <p className="muted">Turn a coding tutorial video into a lesson you type along with.</p>

      <form
        className="url-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (videoId && !locked) send({ type: 'build', url, options });
        }}
      >
        <input
          ref={input}
          className="url"
          type="text"
          value={url}
          disabled={locked}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Paste a YouTube link, e.g. https://www.youtube.com/watch?v=…"
          aria-label="YouTube link"
          aria-describedby="url-check"
          spellCheck={false}
        />
        <button className="primary" type="submit" disabled={locked || !videoId}>
          Build lesson
        </button>
      </form>
      <p id="url-check" className={`url-check ${locked ? 'locked' : url.trim() ? (videoId ? 'ok' : 'bad') : ''}`} aria-live="polite">
        {locked ? NOT_READY : !url.trim() ? ' ' : videoId ? '✓ That’s a YouTube video link.' : 'That doesn’t look like a YouTube video link.'}
      </p>
      <p className="alt-sources">
        <button className="link" onClick={showContinue}>
          Open Lesson
        </button>
        {' · '}
        <button className="link" disabled={locked} onClick={() => send({ type: 'openVideoFile' })}>
          Open Video File
        </button>
      </p>

      {firstRun && (
        <p className="first-run">
          {locked ? 'Try a sample lesson while you set up: ' : 'Paste a YouTube link to start, or try a sample lesson: '}
          <SampleLinks />.
        </p>
      )}

      {/* Setup is at the top while something is missing, and the last thing on the page once all is ready. */}
      {locked && <Setup items={setup} install={install} />}
      <details className="options" open>
        <summary>Build options</summary>
        <fieldset>
          <legend>Model</legend>
          {MODELS.map((m) => (
            <label key={m.id} className="radio">
              <input type="radio" name="model" checked={options.model === m.id} onChange={() => change({ ...options, model: m.id }, true)} /> {m.label}{' '}
              <span className="muted">({m.hint})</span>
            </label>
          ))}
          <label className="radio">
            <input
              type="radio"
              name="model"
              checked={!MODELS.some((m) => m.id === options.model)}
              onChange={() => setOptions({ ...options, model: '' })}
            />{' '}
            Other model…
          </label>
          {!MODELS.some((m) => m.id === options.model) && (
            <input
              className="other-model"
              type="text"
              placeholder="e.g. claude-opus-5-5"
              value={options.model}
              onChange={(e) => setOptions({ ...options, model: e.target.value })}
              onBlur={() => change(options, true)}
              onKeyDown={(e) => e.key === 'Enter' && change(options, true)}
              aria-label="Model name"
            />
          )}
          <p className="muted small" aria-live="polite">
            {data.checkedModels[options.model] ? `✓ Ready: ${data.checkedModels[options.model]}` : options.model ? 'Checked when you build.' : ''}
          </p>
        </fieldset>
        <div className="field request-box">
          <label htmlFor="request">
            Lesson request <span className="muted">(optional)</span>
          </label>
          <textarea
            id="request"
            rows={3}
            maxLength={MAX_REQUEST}
            placeholder="e.g. Skip the parts about functions, focus on HTML elements, and make the lesson 20 minutes long"
            value={options.request}
            onChange={(e) => setOptions({ ...options, request: e.target.value })}
            onBlur={() => change(options)}
            aria-describedby="request-help"
          />
          <p id="request-help" className="muted small">
            Say what to skip, what to focus on, how long the lesson should be, or how to explain things. It’s used for the next lesson you build.
          </p>
        </div>
        <MinimumBox value={options.minimum} onChange={(minimum) => change({ ...options, minimum })} />
        <label className="check">
          <input type="checkbox" checked={options.screenCheck} onChange={(e) => change({ ...options, screenCheck: e.target.checked })} /> Check against the video screen
        </label>
        <p className="muted small">Reads the code shown in the video. Slower, but more accurate, and the score is measured instead of estimated.</p>
      </details>

      <section aria-labelledby="continue-title" className={`lesson-list${flash ? ' flash' : ''}`}>
        <div className="section-head">
          <h2 id="continue-title" ref={continueHeading} tabIndex={-1}>
            Continue Lesson
          </h2>
          <button className="secondary" onClick={() => send({ type: 'uploadLesson' })}>
            Upload Lesson
          </button>
        </div>
        {data.active.length ? (
          <Paged cards={data.active} label="Continue Lesson" render={(c) => <ContinueCard key={c.path} card={c} />} />
        ) : (
          <p className="muted empty">No lessons in progress yet.</p>
        )}
        <p className="muted small">
          Don’t see your lesson? Choose Upload Lesson and pick its folder (the one with a <code>.learn-to-code</code> folder inside). Have a{' '}
          <code>lesson.json</code> file?{' '}
          <button className="link" onClick={() => send({ type: 'openLessonFile' })}>
            Open it instead
          </button>
          .
        </p>
      </section>
      {data.completed.length > 0 && (
        <section aria-labelledby="completed-title" className="lesson-list">
          <h2 id="completed-title">Completed Projects</h2>
          <Paged cards={data.completed} label="Completed Projects" render={(c) => <CompletedCard key={c.path} card={c} />} />
        </section>
      )}
      {!firstRun && (
        <p className="muted small">
          Try a sample lesson: <SampleLinks />
        </p>
      )}
      <p className="muted small">Projects are saved in {data.projectsFolder}</p>
      {!locked && <Setup items={setup} install={install} />}
    </main>
  );
}

/**
 * Minimum confidence: type a whole number from 1 to 100 (empty means Off), or pick Off, 50, 60,
 * 70, 80 or 90 from the ▾ list. Saved on Enter, on leaving the box, or on picking.
 */
function MinimumBox({ value, onChange }: { value: number | null; onChange(minimum: number | null): void }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => setText(value === null ? '' : String(value)), [value]);

  /** Saves the typed value, or marks the box when it isn't a number from 1 to 100. */
  const commit = () => {
    const n = parseMinimum(text);
    if (n === undefined) return setBad(true);
    setBad(false);
    setText(n === null ? '' : String(n));
    if (n !== value) onChange(n);
  };
  /** Saves a value picked from the list and closes it. */
  const pick = (n: number | null) => {
    setOpen(false);
    setBad(false);
    setText(n === null ? '' : String(n));
    if (n !== value) onChange(n);
    field.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  return (
    <div className="field minimum">
      <label htmlFor="minimum">Minimum confidence</label>
      <div
        className="combo"
        ref={box}
        onBlur={(e) => {
          if (!box.current?.contains(e.relatedTarget as Node)) {
            setOpen(false);
            commit();
          }
        }}
      >
        <input
          id="minimum"
          ref={field}
          type="text"
          inputMode="numeric"
          placeholder="Off"
          value={text}
          size={4}
          maxLength={5}
          aria-invalid={bad}
          aria-describedby="minimum-help"
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              setOpen(false);
              commit();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
            } else if (e.key === 'Escape') setOpen(false);
          }}
        />
        {text.trim() && !/%\s*$/.test(text) && (
          <span className="combo-unit" aria-hidden="true">
            %
          </span>
        )}
        <button type="button" className="secondary combo-toggle" aria-label="Pick a minimum" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
          ▾
        </button>
        {open && (
          <div className="menu combo-list" role="listbox" aria-label="Minimum confidence">
            {[null, ...MINIMUMS].map((n) => (
              <button
                key={n ?? 'off'}
                type="button"
                role="option"
                aria-selected={n === value}
                className={`link${n === value ? ' selected' : ''}`}
                onClick={() => pick(n)}
                onKeyDown={(e) => e.key === 'Escape' && (setOpen(false), field.current?.focus())}
              >
                {n === null ? 'Off' : `${n}%`}
              </button>
            ))}
          </div>
        )}
      </div>
      <p id="minimum-help" className={`muted small${bad ? ' bad' : ''}`} aria-live="polite">
        {bad
          ? 'Enter a number from 1 to 100, or leave it empty for Off.'
          : 'With a minimum, Learn to Code keeps improving the lesson until its score reaches it, or until you stop it.'}
      </p>
    </div>
  );
}

/** Shows one page of cards (5 per page) and, when there are more, the « ‹ [n] of N › » page controls. */
function Paged({ cards, label, render }: { cards: LessonCard[]; label: string; render(card: LessonCard): ReactNode }) {
  const [page, setPage] = useState(0);
  const pages = pageCount(cards.length);
  const at = Math.min(page, pages - 1); // after Remove or Delete empties the last page, show the new last page
  return (
    <>
      {cards.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE).map(render)}
      {pages > 1 && <Pager page={at} pages={pages} label={label} onPage={setPage} />}
    </>
  );
}

/** First, previous, a page number you can type, next and last. */
function Pager({ page, pages, label, onPage }: { page: number; pages: number; label: string; onPage(page: number): void }) {
  const [typed, setTyped] = useState(String(page + 1));
  useEffect(() => setTyped(String(page + 1)), [page]);
  /** Goes to the typed page, or puts the current page back if the text isn't a page. */
  const go = () => {
    const p = parsePage(typed, pages);
    if (p === undefined) setTyped(String(page + 1));
    else onPage(p);
  };
  return (
    <nav className="pager" aria-label={`${label} pages`}>
      <button className="secondary icon" aria-label="First page" disabled={page === 0} onClick={() => onPage(0)}>
        «
      </button>
      <button className="secondary icon" aria-label="Previous page" disabled={page === 0} onClick={() => onPage(page - 1)}>
        ‹
      </button>
      <input
        className="page-box"
        type="text"
        inputMode="numeric"
        size={3}
        value={typed}
        aria-label={`Page number, 1 to ${pages}`}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={go}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go();
          if (e.key === 'Escape') setTyped(String(page + 1));
        }}
      />
      <span className="muted">of {pages}</span>
      <button className="secondary icon" aria-label="Next page" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>
        ›
      </button>
      <button className="secondary icon" aria-label="Last page" disabled={page >= pages - 1} onClick={() => onPage(pages - 1)}>
        »
      </button>
    </nav>
  );
}

/** A card for an unfinished lesson: progress, whether skipping is on, last opened, Continue, and the ⋯ menu. */
function ContinueCard({ card }: { card: LessonCard }) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="card">
      <div className="card-main">
        <CardTitle card={card} renaming={renaming} onRenamed={() => setRenaming(false)} />
        <span className="muted">
          {card.channel && `${card.channel} · `}Step {Math.min(card.step + 1, card.steps)} of {card.steps}
          {card.projectsTotal > 1 && ` · ${card.projectsDone} of ${card.projectsTotal} projects done`}
          {card.skipping && ' · skips enabled'} · last opened {relativeDay(card.lastOpenedAt)}
        </span>
      </div>
      <div className="card-actions">
        <button className="primary" onClick={() => send({ type: 'continue', path: card.path })}>
          Continue
        </button>
        <CardMenu card={card} onRename={() => setRenaming(true)} />
      </div>
    </div>
  );
}

/** A card for a finished lesson: date, skipped steps, Open folder, Open in browser, Repeat, and the ⋯ menu. */
function CompletedCard({ card }: { card: LessonCard }) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="card">
      <div className="card-main">
        <CardTitle card={card} renaming={renaming} onRenamed={() => setRenaming(false)} />
        <span className="muted">
          Completed {relativeDay(card.completedAt ?? card.lastOpenedAt)}
          {card.skipped > 0 && ` · ${card.skipped} step${card.skipped === 1 ? '' : 's'} skipped`}
        </span>
      </div>
      <div className="card-actions">
        <button className="secondary" onClick={() => send({ type: 'openFolder', path: card.path })}>
          Open folder
        </button>
        {card.hasHtml && (
          <button className="secondary" onClick={() => send({ type: 'openInBrowser', path: card.path })}>
            Open in browser
          </button>
        )}
        <button className="secondary" onClick={() => send({ type: 'repeat', path: card.path })}>
          Repeat
        </button>
        <CardMenu card={card} onRename={() => setRenaming(true)} />
      </div>
    </div>
  );
}

/** Links to the two sample lessons: the type-along to-do list and the flexbox concept lesson. */
function SampleLinks() {
  return (
    <>
      <button className="link" onClick={() => send({ type: 'trySample' })}>
        type-along
      </button>
      {' or '}
      <button className="link" onClick={() => send({ type: 'trySample', sample: 'concepts' })}>
        concepts
      </button>
    </>
  );
}

/** A card's title with its tag, Type-Along (purple) or Concepts (blue); a text box while renaming. */
function CardTitle({ card, renaming, onRenamed }: { card: LessonCard; renaming: boolean; onRenamed(): void }) {
  if (renaming) return <RenameBox card={card} onDone={onRenamed} />;
  const concepts = card.kind === 'concepts';
  return (
    <strong>
      {card.title}
      <span className={`kind-tag ${concepts ? 'concepts' : 'type-along'}`}>{concepts ? 'Concepts' : 'Type-Along'}</span>
    </strong>
  );
}

/**
 * Rename's text box: Enter or clicking away saves, and Escape cancels. An empty name
 * brings back the one the lesson was generated with, which the empty box shows in gray.
 */
function RenameBox({ card, onDone }: { card: LessonCard; onDone(): void }) {
  const [text, setText] = useState(card.title);
  const finished = useRef(false);
  /** Closes the box, sending the new name when it should be saved and has changed. */
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const title = text.replace(/\s+/g, ' ').trim();
    if (save && title !== card.title) send({ type: 'rename', path: card.path, title });
    onDone();
  };
  return (
    <input
      className="rename-box"
      type="text"
      value={text}
      placeholder={card.originalTitle ?? card.title}
      maxLength={120}
      autoFocus
      spellCheck={false}
      aria-label={`New name for ${card.title}`}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          finish(e.key === 'Enter');
        }
      }}
    />
  );
}

/**
 * The ⋯ menu on a lesson card: Duplicate, Remove from list, Rename and Show folder, then Delete
 * in red at the bottom. Closes on Escape or a click outside it.
 */
function CardMenu({ card, onRename }: { card: LessonCard; onRename(): void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  /** Closes the menu and sends the chosen action. */
  const choose = (type: 'duplicate' | 'removeFromList' | 'showFolder' | 'delete') => {
    setOpen(false);
    send({ type, path: card.path });
  };
  return (
    <div className="menu-wrap" ref={box}>
      <button className="secondary icon" aria-label={`More actions for ${card.title}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <div className="menu" role="menu">
          <button role="menuitem" className="link" onClick={() => choose('duplicate')}>
            Duplicate
          </button>
          <button role="menuitem" className="link" onClick={() => choose('removeFromList')}>
            Remove from list
          </button>
          <button
            role="menuitem"
            className="link"
            onClick={() => {
              setOpen(false);
              onRename();
            }}
          >
            Rename
          </button>
          <button role="menuitem" className="link" onClick={() => choose('showFolder')}>
            Show folder
          </button>
          <hr className="menu-line" />
          <button role="menuitem" className="link menu-delete" onClick={() => choose('delete')}>
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

/** Says when something happened: "today", "yesterday", "3 days ago" or a date. */
export function relativeDay(iso: string): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime()) || then.getTime() === 0) return 'a while ago';
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return then.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: then.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
