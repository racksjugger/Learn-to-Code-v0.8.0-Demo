// What runs in the preview's frame before the lesson's page does. The frame keeps the page away from VS Code and the
// computer (previewHtml.ts), which also takes away the page's own files, storage and inline scripts, so these stand in for
// them. Like the Console strip, they're put into the frame as text, so they can't use anything outside themselves.

export type Page = {
  file: string; // the HTML file to show
  code: Record<string, string>; // the project's HTML, CSS and JavaScript, by path
  media: Record<string, { type: string; base64?: string }>; // the pictures, sounds and fonts in its folder, by path; without `base64` if there was no room for it
};

/** Stands in for localStorage and sessionStorage: works like them on the values in `data`, and calls `save` after each change. */
export function pageStorage(data: Record<string, string>, save: () => void): Storage {
  const methods: Storage = {
    get length() {
      return Object.keys(data).length;
    },
    key: (index) => Object.keys(data)[index] ?? null,
    getItem: (key) => (Object.hasOwn(data, key) ? data[key] : null),
    setItem: (key, value) => {
      data[key] = String(value);
      save();
    },
    removeItem: (key) => {
      delete data[key];
      save();
    },
    clear: () => {
      for (const key of Object.keys(data)) delete data[key];
      save();
    },
  };
  // Values can also be used as properties: localStorage.name = 'Bob'.
  return new Proxy(data, {
    get: (_, key) => Reflect.get(Object.hasOwn(methods, key) ? methods : data, key),
    set: (_, key, value) => {
      methods.setItem(String(key), value);
      return true;
    },
    deleteProperty: (_, key) => {
      methods.removeItem(String(key));
      return true;
    },
  }) as unknown as Storage;
}

/**
 * Takes the old "paste" command away from the page, which could read the clipboard with it: VS Code allows that everywhere.
 * The page mustn't get the real execCommand, so this uses nothing that the page's code could replace.
 */
export function blockPaste(): void {
  const { execCommand } = Document.prototype;
  const { apply } = Reflect;
  Document.prototype.execCommand = function (command, ui, value) {
    const name = `${command}`;
    return name[0] !== 'p' && name[0] !== 'P' && apply(execCommand, this, [name, !!ui, `${value ?? ''}`]);
  };
}

/** Opens a lesson's page in the preview's frame: puts its files in place of the links to them, and gives it storage. */
export function openPage(storage: typeof pageStorage, { file: page, code, media }: Page): void {
  document.currentScript?.remove();

  // The new way to copy isn't allowed in the frame, so it's done the old way.
  if (navigator.clipboard) {
    navigator.clipboard.writeText = async (text) => {
      /** Copies the text instead of what's selected. */
      const put = (e: ClipboardEvent) => {
        e.clipboardData!.setData('text/plain', text);
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      addEventListener('copy', put, true);
      const copied = document.execCommand('copy');
      removeEventListener('copy', put, true);
      if (!copied) throw new DOMException('A page can copy only right after a click or a key.', 'NotAllowedError');
    };
  }

  // Storage is kept by the frame's owner, and in the frame's name, which is still there when the page reloads itself.
  const stored: Record<string, Record<string, string>> = { local: {}, session: {} };
  try {
    Object.assign(stored, JSON.parse(window.name));
  } catch {
    // nothing saved yet
  }
  const frameName = Object.getOwnPropertyDescriptor(window, 'name')!;
  /** Saves what's in storage. */
  const save = () => {
    const all = JSON.stringify(stored);
    frameName.set!.call(window, all);
    parent.postMessage(all, '*');
  };
  for (const kind of ['local', 'session']) Object.defineProperty(window, `${kind}Storage`, { value: storage(stored[kind], save) });
  let name = ''; // what the page gets instead: many pages have a variable called name
  Object.defineProperty(window, 'name', { configurable: true, get: () => name, set: (value) => (name = String(value)) });
  Object.defineProperty(document, 'cookie', { get: () => '', set: () => undefined });

  /** Says why the page stays in the preview when it would go to another one. */
  const explain = () => console.warn('The preview doesn’t open other pages or send forms. Open the page in your browser to try that.');
  /** Keeps the page in the preview. */
  const stay = (e: Event) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    explain();
  };
  /** Handles clicks on links. */
  const click = (e: Event) => {
    const link = e.target instanceof Element && e.target.closest('a[href]')?.getAttribute('href');
    if (typeof link !== 'string' || /^\s*#/.test(link)) return;
    const js = /^\s*javascript:([\s\S]*)/i.exec(link)?.[1];
    if (js === undefined) return stay(e);
    if (e.defaultPrevented) return;
    e.preventDefault();
    (0, eval)(js); // the frame doesn't run these by itself
  };
  /** Handles forms that are sent. */
  const submit = (e: Event) => {
    if ((e.target as Element).getAttribute('method')?.toLowerCase() !== 'dialog') stay(e);
  };
  /** Says what the page can't load because of the preview's rules. */
  const blocked = ({ blockedURI, effectiveDirective }: SecurityPolicyViolationEvent) => {
    if (effectiveDirective === 'form-action') explain();
    else if (/^https?:/.test(blockedURI)) console.warn(`The preview can’t load “${blockedURI}”. Open the page in your browser to see all of it.`);
  };
  /** Explains the errors that come from the preview, and not from the learner's code. */
  const failed = (e: Event) => {
    const { message, reason } = e as Partial<ErrorEvent & PromiseRejectionEvent>;
    const text = String(reason?.message ?? message);
    if (/on 'Location'/.test(text)) explain();
    if (/'fetch'.* parse URL|'XMLHttpRequest': Invalid URL/.test(text)) console.warn('A page’s code can load other files only from a web server, so that doesn’t work in the preview.');
  };
  /** Listens to the page. Doing it twice changes nothing, but document.write() can end it. */
  const listen = () => {
    addEventListener('click', click);
    addEventListener('submit', submit);
    addEventListener('securitypolicyviolation', blocked);
    addEventListener('error', failed);
    addEventListener('unhandledrejection', failed);
  };
  listen();
  window.open = () => {
    explain();
    return null;
  };
  // A page that focuses its text box when it opens would take the keyboard away from the lesson, at every step.
  for (const { prototype } of [HTMLElement, SVGElement]) {
    const { focus } = prototype;
    prototype.focus = function (options) {
      if (document.hasFocus()) focus.call(this, options);
    };
  }
  for (const { prototype } of [HTMLInputElement, HTMLTextAreaElement]) {
    const { select } = prototype;
    prototype.select = function () {
      if (document.hasFocus()) select.call(this);
    };
  }
  const { showModal } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function () {
    const { inert } = this;
    this.inert ||= !document.hasFocus(); // then it opens without taking the keyboard
    showModal.call(this);
    this.inert = inert;
  };

  const urls: Record<string, string> = Object.create(null); // where each file is, by its path in small letters
  const paths: Record<string, string> = Object.create(null); // and the other way around, as the page wrote it
  const tooBig = new Set<string>(); // the files there was no room for
  /** Makes a file that the page can load, and returns where it is. */
  function add(path: string, type: string, data: BlobPart): string {
    const url = URL.createObjectURL(new Blob([data], { type }));
    paths[url] = path;
    return (urls[path.toLowerCase()] = url);
  }
  /** Returns where the file is that a link in the file `from` points to, or undefined if it isn't one of the lesson's. */
  function locate(link: string, from = page): string | undefined {
    try {
      const { host, pathname } = new URL(link, `https://lesson/${from}`);
      const path = host === 'lesson' ? decodeURIComponent(pathname.slice(1)).toLowerCase() : '';
      const file = path in urls ? undefined : Object.keys(code).find((f) => f.toLowerCase() === path && /\.(css|m?js)$/i.test(f));
      if (file) {
        urls[path] = ''; // shortcut: files that use each other in a circle don't load, until a lesson has some
        if (/\.css$/i.test(file)) add(file, 'text/css', styles(code[file], file));
        else add(file, 'text/javascript', imports(code[file], file));
      }
      if (tooBig.delete(path)) console.warn(`“${path}” is too big for the preview. Open the page in your browser to see it.`);
      const url = urls[path];
      if (url && from === page) paths[url] = link;
      return url || undefined;
    } catch {
      return undefined; // it isn't a link
    }
  }
  /** Puts in the files that styles use, as in url(cat.png) and @import "more.css". */
  function styles(css: string, from = page): string {
    return css.replace(/(@import\s+)(["'])([^"']+)\2|url\(\s*(?:"([^"]+)"|'([^']+)'|([^"'()]+?))\s*\)/gi, (all, start = '', _quote, more?: string, a?: string, b?: string, c?: string) => {
      const url = locate((more ?? a ?? b ?? c)!, from);
      return url ? `${start}url(${url})` : all;
    });
  }
  /** Puts in the files that a script imports. */
  function imports(js: string, from = page): string {
    return js.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.{0,2}\/[^"']+)\2/g, (all, start: string, quote: string, link: string) => {
      const url = locate(link, from);
      return url ? start + quote + url + quote : all;
    });
  }
  /** Puts in the files that an attribute points to. */
  function linked(tag: string, attribute: string, value: string): string {
    if (attribute === 'style') return styles(value);
    if (attribute === 'srcset') return value.replace(/[^\s,]+/g, (link) => locate(link) ?? link);
    return attribute === 'src' || attribute === 'poster' || (attribute === 'href' && /^(link|image)$/i.test(tag)) ? (locate(value) ?? value) : value;
  }
  for (const [path, { type, base64 }] of Object.entries(media)) {
    if (base64 === undefined) tooBig.add(path.toLowerCase());
    else add(path, type, Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
  }

  // Code that reads the page finds the links as they were written.
  const { getAttribute } = Element.prototype;
  /** Puts back the links that were replaced. */
  const written = (text: string) => text.replace(/blob:null\/[-\w]+/g, (url) => paths[url] ?? url);
  Element.prototype.getAttribute = function (attribute) {
    const value = getAttribute.call(this, attribute);
    return value && written(value);
  };
  for (const html of ['innerHTML', 'outerHTML']) {
    const real = Object.getOwnPropertyDescriptor(Element.prototype, html)!;
    Object.defineProperty(Element.prototype, html, {
      ...real,
      get() {
        return written(real.get!.call(this));
      },
    });
  }

  /** Makes an attribute work that doesn't by itself in the frame: an event's code (onclick="start()"), or a file set by the page's own code. */
  function work(element: Element, attribute: string): void {
    const value = getAttribute.call(element, attribute);
    if (attribute.startsWith('on')) {
      let run: unknown = null;
      try {
        // As in a browser, the code can use its element's properties as if they were variables.
        if (value !== null) run = new Function('event', `with (document) with (this.form || {}) with (this) {\n${value}\n}`);
      } catch {
        // it's still being typed
      }
      Object.assign(element, { [attribute]: run });
    } else if (value) {
      const link = linked(element.localName, attribute, value);
      if (link !== value) element.setAttribute(attribute, link);
    }
  }
  const seen = new WeakSet<Element>();
  new MutationObserver((changes) => {
    listen();
    for (const { target, attributeName, addedNodes } of changes) {
      if (attributeName) work(target as Element, attributeName);
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        for (const element of [node, ...node.querySelectorAll('*')]) {
          if (!seen.has(element)) element.getAttributeNames().forEach((attribute) => work(element, attribute));
          seen.add(element);
        }
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true });

  // Pictures and sounds that aren't on the page yet: img.src = 'cat.png', new Audio('beep.mp3').
  if (Object.keys(media).length) {
    for (const { prototype } of [HTMLImageElement, HTMLMediaElement, HTMLSourceElement]) {
      const src = Object.getOwnPropertyDescriptor(prototype, 'src')!;
      Object.defineProperty(prototype, 'src', {
        ...src,
        get() {
          const url = src.get!.call(this);
          return paths[url] ?? url; // for code that looks at which picture it is
        },
        set(link) {
          src.set!.call(this, locate(String(link)) ?? link);
        },
      });
    }
    const RealAudio = Audio;
    Object.assign(window, {
      Audio: function (link?: string) {
        const audio = new RealAudio();
        if (link !== undefined) audio.src = link;
        return audio;
      },
    });
  }

  // Only tags are changed: a link in a text, a comment or a script's own code stays as it is.
  const html = (code[page] ?? '').replace(
    /<!--[\s\S]*?(?:-->|$)|<(?:(script|style|textarea|title)\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)(<\/\1\s*>|$)|([a-z][^\s>/]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>)/gi,
    (all, raw?: string, rawAttributes?: string, inside?: string, end?: string, name?: string, attributes?: string) => {
      const tag = raw ?? name;
      if (!tag) return all;
      const links = (rawAttributes ?? attributes)!.replace(/([^\s"'=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/g, (written, attribute: string, a?: string, b?: string, c?: string) => {
        const value = (a ?? b ?? c)!;
        const link = linked(tag, attribute.toLowerCase(), value);
        const quote = b === undefined ? '"' : "'";
        return link === value ? written : `${attribute}=${quote}${link}${quote}`;
      });
      if (!raw) return `<${tag}${links}>`;
      if (/^style$/i.test(raw)) return `<${tag}${links}>${styles(inside!)}${end}`;
      // The frame runs only scripts that are files, so the page's own scripts become files.
      const inline = /^script$/i.test(raw) && inside!.trim() && !/\bsrc\s*=/i.test(links) && (!/\btype\s*=/i.test(links) || /\btype\s*=\s*["']?(module|(text|application)\/javascript)\b/i.test(links));
      return inline ? `<${tag}${links} src="${URL.createObjectURL(new Blob([imports(inside!)], { type: 'text/javascript' }))}">${end}` : `<${tag}${links}>${inside}${end}`;
    },
  );
  document.write(html);
}
