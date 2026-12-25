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
    if (isList) return `${type === 'Array' ? '' : `${type} `}[${cut(Array.from(value as ArrayLike<unknown>, (v) => v), (v) => spell(v, inside))}]`;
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

/**
 * Puts the Console strip on the preview page, hidden until the page prints something, with the "script isn't finished"
 * banner under it. Errors in the learner's code aren't shown: code that's still being typed always has some. It also
 * stops loops that never end, which would freeze the preview, and stands in for popups, which VS Code doesn't show.
 */
export function consoleStrip(format: typeof formatConsole, unfinished: boolean): void {
  const root = document.documentElement;
  const host = document.createElement('learn-to-code-console'); // outside <body> and in its own shadow tree, so the page's code and CSS don't touch it
  host.style.cssText = ['all:initial', 'display:block', 'position:fixed', 'inset:auto 0 0 0', 'z-index:2147483647'].map((rule) => `${rule}!important`).join(';');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      details { max-height: 40vh; overflow: auto; background: #1e1e1e; color: #d4d4d4; border-top: 1px solid #3c3c3c; font: 13px/1.5 Consolas, "Courier New", monospace; }
      summary { position: sticky; top: 0; padding: 4px 12px; background: #252526; color: #cccccc; font: 600 12px/1.5 "Segoe UI", system-ui, sans-serif; cursor: pointer; }
      summary:focus-visible { outline: 1px solid #007fd4; outline-offset: -1px; }
      p { display: flex; gap: 12px; margin: 0; padding: 2px 12px; border-top: 1px solid rgb(128 128 128 / 25%); white-space: pre-wrap; overflow-wrap: anywhere; }
      p[data-times]::after { content: '×' attr(data-times); margin-left: auto; opacity: 0.8; white-space: nowrap; }
      .warn { color: #cca700; }
      .warn::before { content: '⚠'; }
      .error { color: #f48771; }
      .error::before { content: '✕'; }
      aside { padding: 6px 12px; font: 13px system-ui, sans-serif; background: #fff3cd; color: #5c4400; border-top: 1px solid #e0c46c; }
    </style>
    <details open hidden><summary>Console</summary><div role="log" aria-label="Console"></div></details>
    ${unfinished ? '<aside>The script isn’t finished yet. It runs once you complete it.</aside>' : ''}`;
  const strip = shadow.querySelector('details')!;
  const list = shadow.querySelector('div')!;
  // Room at the end of the page, so that what the strip covers can be scrolled to.
  new ResizeObserver(() => root.style.setProperty('padding-bottom', `${host.offsetHeight}px`)).observe(host);
  if (unfinished) root.append(host);

  let moving = false;
  /** Adds a line to the strip, or counts it if it's the same as the last one, and keeps the newest line in view. */
  function print(kind: string, text: string): void {
    const follow = moving || strip.scrollHeight - strip.scrollTop - strip.clientHeight < 30; // unless the learner scrolled up
    const last = list.lastElementChild as HTMLElement | null;
    if (last && last.className === kind && last.firstChild?.textContent === text) last.dataset.times = String(Number(last.dataset.times ?? 1) + 1);
    else {
      const line = document.createElement('p');
      line.className = kind;
      line.append(document.createElement('span'));
      line.firstElementChild!.textContent = text;
      list.append(line);
      if (list.childElementCount > 200) list.firstElementChild!.remove();
    }
    strip.hidden = false;
    if (!host.isConnected) root.append(host);
    if (!follow || moving) return;
    moving = true;
    requestAnimationFrame(() => {
      moving = false;
      strip.scrollTop = strip.scrollHeight;
    });
  }

  for (const kind of ['log', 'info', 'debug', 'warn', 'error', 'dir', 'table'] as const) {
    const original = console[kind].bind(console);
    console[kind] = (...args: unknown[]) => {
      original(...args);
      print(kind, format(kind === 'dir' || kind === 'table' ? args.slice(0, 1) : args));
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
    if (now - began > 1000) stop('A loop didn’t end, so the preview stopped it. That’s normal if you’re still writing it.');
  }
  Object.assign(window, { learnToCodeTurn, confirm: ask, prompt: ask, alert: (text: unknown = '') => print('log', `alert: ${text}`) });

  const clear = console.clear.bind(console);
  console.clear = () => {
    clear();
    list.replaceChildren();
    strip.hidden = true;
  };
}
