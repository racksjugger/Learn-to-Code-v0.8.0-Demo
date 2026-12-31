// The preview's Console strip: what the learner's code prints, at the bottom of the page. Both
// functions run inside the preview page, where previewHtml.ts puts them as text, so they can't use anything outside themselves.

/** Turns what was printed into the text to show: text as it is, and lists and objects spelled out as in a browser's console. */
export function formatConsole(args: unknown[]): string {
  let left = 300; // how many lists and objects to spell out, so that a huge one can't freeze the page

  /** Spells out a value that's inside the lists and objects in `parents`. */
  function spell(value: unknown, parents: unknown[] = []): string {
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value === 'function') return /^class\b/.test(String(value)) ? `class ${value.name}` : `ƒ ${value.name}()`;
    if (typeof value !== 'object' || value === null) return Object.is(value, -0) ? '-0' : String(value);
    if (value instanceof Date || value instanceof Error || value instanceof RegExp) return String(value);
    const { nodeType, outerHTML, nodeName } = value as { nodeType?: number; outerHTML?: string; nodeName?: string };
    if (nodeType !== undefined && typeof nodeName === 'string') {
      if (!outerHTML) return nodeName; // the document, or a piece of text
      return outerHTML.length <= 120 ? outerHTML : `${outerHTML.slice(0, outerHTML.indexOf('>') + 1)}…`;
    }
    if (parents.includes(value)) return '(itself)';
    const { length } = value as ArrayLike<unknown>;
    const isList = Array.isArray(value) || (typeof length === 'number' && ('item' in value || ArrayBuffer.isView(value)));
    if (parents.length > 4 || --left < 0) return isList ? '[…]' : '{…}';
    const inside = [...parents, value];
    const type = typeof value.constructor === 'function' ? value.constructor.name : '';
    if (isList) return `${type === 'Array' ? '' : `${type} `}[${cut(Array.from({ length: Math.min(length, 101) }, (_, i) => (value as ArrayLike<unknown>)[i]), (v) => spell(v, inside))}]`;
    if (value instanceof Map) return `Map {${cut([...value], ([k, v]) => `${spell(k, inside)} => ${spell(v, inside)}`)}}`;
    if (value instanceof Set) return `Set {${cut([...value], (v) => spell(v, inside))}}`;
    const properties = cut(Object.keys(value), (key) => {
      const found = Object.getOwnPropertyDescriptor(value, key);
      return `${/^[\w$]+$/.test(key) ? key : JSON.stringify(key)}: ${found && 'value' in found ? spell(found.value, inside) : '…'}`;
    });
    return `${type === 'Object' || !type ? '' : `${type} `}{${properties}}`;
  }

  /** Lists items with commas between them, stopping after 100. */
  function cut<T>(items: T[], show: (item: T) => string): string {
    return [...items.slice(0, 100).map(show), ...(items.length > 100 ? ['…'] : [])].join(', ');
  }

  /** Shows one printed value: text as it is, and anything else spelled out. */
  function shown(value: unknown): string {
    try {
      return typeof value === 'string' ? value : spell(value);
    } catch {
      return '(a value that can’t be shown)';
    }
  }

  const rest = [...args];
  // "%s is %d" takes its values from what follows it.
  if (typeof rest[0] === 'string' && rest.length > 1) {
    const template = rest.shift() as string;
    const text = template.replace(/%[sdifoOc%]/g, (code) => {
      if (code === '%%') return '%';
      if (!rest.length) return code;
      const value = rest.shift();
      if (code === '%c') return ''; // colors and fonts
      if (code === '%d' || code === '%i') return String(parseInt(String(value), 10));
      return code === '%f' ? String(parseFloat(String(value))) : shown(value);
    });
    rest.unshift(text);
  }
  const line = rest.map(shown).join(' ');
  return line.length > 5000 ? `${line.slice(0, 5000)}…` : line;
}

/** The strip's colors: the program's themes (webview/src/styles.css), and a light high contrast for VS Code's own. */
export type Look = 'dark' | 'light' | 'contrast' | 'contrastLight';

/**
 * Puts the Console strip on the preview page, hidden until the page prints something, with the "script isn't finished"
 * banner under it. The page's owner can send it another look: { look: 'light' }. Errors in the learner's code aren't
 * shown: code that's still being typed always has some. It also stops loops that never end, which would freeze the
 * preview, and stands in for popups, which VS Code doesn't show.
 */
export function consoleStrip(format: typeof formatConsole, unfinished: boolean, look: Look): void {
  const host = document.createElement('learn-to-code-console'); // outside <body> and in its own shadow tree, so the page's code and CSS don't touch it
  host.style.cssText = ['all:initial', 'display:block', 'position:fixed', 'inset:auto 0 0 0', 'z-index:2147483647'].map((rule) => `${rule}!important`).join(';');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      section { --bg: #1e1e1e; --fg: #d4d4d4; --bar: #252526; --muted: #9d9d9d; --border: #3c3c3c; --line: #80808040; --warning: #cca700; --error: #f48771; --focus: #007fd4; --thumb: #79797966; color-scheme: dark; }
      [data-look='light'] { --bg: #ffffff; --fg: #3b3b3b; --bar: #f8f8f8; --muted: #616161; --border: #d4d4d4; --warning: #8a5a00; --error: #a1260d; --focus: #005fb8; --thumb: #64646466; color-scheme: light; }
      [data-look='contrast'] { --bg: #000000; --fg: #ffffff; --bar: #000000; --muted: #d7d7d7; --border: #6fc3df; --line: #6fc3df66; --warning: #ffd370; --focus: #f38518; --thumb: #6fc3df99; }
      [data-look='contrastLight'] { --bg: #ffffff; --fg: #292929; --bar: #ffffff; --muted: #484848; --border: #0f4a85; --line: #0f4a8566; --warning: #895503; --error: #b5200d; --focus: #006bbd; --thumb: #0f4a8599; color-scheme: light; }
      details { max-height: 40vh; overflow: auto; scrollbar-color: var(--thumb) transparent; background: var(--bg); color: var(--fg); border-top: 1px solid var(--border); font: 13px/1.5 Consolas, "Courier New", monospace; }
      summary { position: sticky; top: 0; padding: 4px 12px; background: var(--bar); font: 600 12px/1.5 "Segoe UI", system-ui, sans-serif; cursor: pointer; }
      summary:focus-visible { outline: 1px solid var(--focus); outline-offset: -1px; }
      p { display: flex; gap: 12px; margin: 0; padding: 2px 12px 2px calc(12px + 16px * var(--depth, 0)); min-height: 1.5em; border-top: 1px solid var(--line); white-space: pre-wrap; overflow-wrap: anywhere; }
      p[data-times]::after { content: '×' attr(data-times); margin-left: auto; color: var(--muted); white-space: nowrap; }
      .warn { color: var(--warning); }
      .warn::before { content: '⚠'; }
      .error { color: var(--error); }
      .error::before { content: '✕'; }
      .note { color: var(--muted); }
      .note[hidden] { display: none; }
      aside { padding: 6px 12px; font: 13px/1.5 "Segoe UI", system-ui, sans-serif; background: var(--bar); color: var(--warning); border-top: 1px solid var(--border); }
    </style>
    <section data-look="${look}">
      <details open hidden><summary>Console</summary><p class="note" hidden>Only the newest 1000 lines are shown.</p><div role="log" aria-label="Console"></div></details>
      ${unfinished ? '<aside>The script isn’t finished yet. It runs once you complete it.</aside>' : ''}
    </section>`;
  const strip = shadow.querySelector('details')!;
  const list = shadow.querySelector('div')!;
  const note = shadow.querySelector<HTMLElement>('.note')!;
  // Room at the end of the page, so that what the strip covers can be scrolled to.
  new ResizeObserver(() => document.documentElement?.style.setProperty('padding-bottom', `${host.offsetHeight}px`)).observe(host);
  if (unfinished) document.documentElement.append(host);

  const owner = parent;
  addEventListener('message', (e) => {
    if (e.source !== owner || !e.data?.look) return;
    e.stopImmediatePropagation(); // the page's own code doesn't expect it
    shadow.querySelector('section')!.dataset.look = e.data.look;
  });

  let moving = false;
  let depth = 0; // how many console.group()s are open
  /** Adds a line to the strip, or counts it if it's the same as the last one, and keeps the newest line in view. */
  function print(kind: string, text: string): void {
    const follow = moving || strip.scrollHeight - strip.scrollTop - strip.clientHeight < 30; // unless the learner scrolled up
    const last = list.lastElementChild as HTMLElement | null;
    if (last && last.className === kind && last.firstChild?.textContent === text && last.style.getPropertyValue('--depth') === String(depth)) last.dataset.times = String(Number(last.dataset.times ?? 1) + 1);
    else {
      const line = document.createElement('p');
      line.className = kind;
      line.style.setProperty('--depth', String(depth));
      line.append(document.createElement('span'));
      line.firstElementChild!.textContent = text;
      list.append(line);
      if (list.childElementCount > 1000) {
        list.firstElementChild!.remove();
        note.hidden = false;
      }
    }
    strip.hidden = false;
    if (!host.isConnected) document.documentElement?.append(host); // document.write() may have made a new page
    if (!follow || moving) return;
    moving = true;
    requestAnimationFrame(() => {
      moving = false;
      strip.scrollTop = strip.scrollHeight;
    });
  }

  const counts = new Map<string, number>();
  const timers = new Map<string, number>();
  /** Prints how long ago console.time() started a timer. */
  const time = (label: unknown = 'default', ...args: unknown[]) => {
    const start = timers.get(`${label}`);
    if (start === undefined) print('warn', `Timer “${label}” doesn’t exist`);
    else print('log', format([`${label}: ${(performance.now() - start).toFixed(2)} ms`.replaceAll('%', '%%'), ...args]));
  };
  /** Prints the title of a group, and moves what follows to the right. */
  const group = (...args: unknown[]) => {
    print('log', format(args.length ? args : ['console.group']));
    depth++;
  };
  /** What the console's methods show in the strip. */
  const shows: Record<string, (...args: unknown[]) => void> = {
    assert: (ok, ...args) => ok || print('error', `Assertion failed: ${args.length ? format(args) : 'console.assert'}`),
    count: (label = 'default') => {
      counts.set(`${label}`, (counts.get(`${label}`) ?? 0) + 1);
      print('log', `${label}: ${counts.get(`${label}`)}`);
    },
    countReset: (label = 'default') => counts.delete(`${label}`),
    group,
    groupCollapsed: group,
    groupEnd: () => (depth = Math.max(0, depth - 1)),
    time: (label = 'default') => timers.has(`${label}`) || timers.set(`${label}`, performance.now()),
    timeLog: time,
    timeEnd: (label = 'default') => {
      time(label);
      timers.delete(`${label}`);
    },
    trace: (...args) => print('log', format(args.length ? args : ['console.trace'])),
  };
  for (const kind of ['log', 'info', 'debug', 'warn', 'error']) shows[kind] = (...args) => print(kind, format(args));
  for (const kind of ['dir', 'dirxml', 'table']) shows[kind] = (value) => print(kind, format([value]));
  const real = console as unknown as typeof shows;
  for (const [kind, show] of Object.entries(shows)) {
    const original = real[kind].bind(console);
    real[kind] = (...args) => {
      original(...args);
      show(...args);
    };
  }

  /** Prints a warning, and ends the code that's running. */
  function stop(why: string): never {
    print('warn', why);
    throw new Error(why);
  }

  /** Says that the preview can't ask the learner something. */
  function ask(question: unknown = ''): never {
    return stop(`The preview can’t ask “${question}”. Open the page in your browser to try it.`);
  }

  let turns = 0;
  let began = 0; // when the code that's running now was first seen looping
  /** Counts a turn of a loop, and stops the code if it has been looping for a second without a break. */
  function learnToCodeTurn(): void {
    if (++turns % 1000) return;
    const now = performance.now();
    if (!began) setTimeout(() => (began = 0)); // waits for a break
    began ||= now;
    if (now - began > 1000) stop('A loop ran for a second without a break, so the preview stopped it. That’s normal if you’re still writing it. If it’s finished, open the page in your browser.');
  }
  Object.assign(window, { learnToCodeTurn, confirm: ask, prompt: ask, alert: (text: unknown = '') => print('log', `alert: ${text}`) });

  const clear = console.clear.bind(console);
  console.clear = () => {
    clear();
    list.replaceChildren();
    depth = 0;
    note.hidden = strip.hidden = true;
  };
}
