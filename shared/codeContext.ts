// Where a space makes a difference in a piece of code, for the checker (codeCheck.ts): inside texts, between two words,
// inside or between operators, in the words of a web page and in CSS selectors. Anywhere else it's a matter of taste.
import type { Unit } from './codeCheck';
import type { Language } from './lesson';

export type Context = {
  counts: boolean[]; // by character: whether a space before it, or none, has to be as in the expected code
  opening: (number | undefined)[]; // for the quotes around a text: where its first quote is
  closing: Map<number, number>; // from a text's first quote to where its last one starts
  within: Map<number, number>; // in a tag's attribute with code: from a text's first quote to the attribute's
  nested: boolean; // a text in the code inside a text can have the same quotes
  inText: boolean[]; // inside quotes
  script: boolean[]; // JavaScript in a web page, where a ; at the end of a line can be left out
  pairs: ReadonlySet<string>; // characters that mean something only together
};

const PAIRS = '== != <= >= => -> <> && || ++ -- += -= *= /= %= .= &= |= ^= ** // /* */ << >> :: := ?? ?. .. |> ~= </ <? ?>'.split(' ');
// Only in these languages. Elsewhere, x<-5 compares with -5, and a=~b has the opposite of b.
const MORE_PAIRS: [string, string][] = [
  ['<-', 'r go haskell scala fsharp ocaml elixir erlang julia'],
  ['=~', 'ruby perl bash groovy crystal'],
  ['!~', 'ruby perl elixir crystal'],
  ['?:', 'kotlin groovy php swift'],
  ['<!', 'html xml'],
];
const INLINE = new Set('a abbr b button cite code em i img input kbd label mark q s select small span strong sub sup time u'.split(' ')); // tags inside a line of words
// Attributes with JavaScript in them, also those of Vue, Alpine and Angular: onclick, @click, :class, v-if, x-data, *ngIf, [value].
const CODE_ATTRIBUTE = /^(on\w+|[@:*[(#].*|(v|x|ng)-.*)=$/i;
// Lists, where spaces around the signs between their values don't count.
const LIST_ATTRIBUTE = /^(content|media|sizes|srcset|accept|allow|coords|d|points|transform|viewbox)=$/i;
const SLOTS: Record<string, string> = { '{{': '}}', '{%': '%}', '<%': '%>' }; // what a page's template fills in

/** Says whether a character can be part of a name or a number, in any alphabet. */
export const isWord = (c: string | undefined) => !!c && /^[\p{L}\p{N}_$]/u.test(c);
/** Says whether a character is a digit from 0 to 9. */
const isDigit = (c: string | undefined) => !!c && /^\d$/.test(c);

/** Finds where spaces count in the expected code. `all`: everywhere, as in Bash. */
export function gapsThatCount(units: Unit[], language: Language, all: boolean): Context {
  const n = units.length;
  const pairs = new Set([...PAIRS, ...MORE_PAIRS.filter(([, languages]) => languages.split(' ').includes(language)).map(([pair]) => pair)]);
  const context: Context = { counts: new Array<boolean>(n).fill(false), opening: new Array<undefined>(n).fill(undefined), closing: new Map(), within: new Map(), nested: language === 'dart', inText: new Array<boolean>(n).fill(false), script: new Array<boolean>(n).fill(false), pairs };
  const { counts } = context;
  const c = (i: number) => units[i]?.c;
  const unclosed = new Set<string>(); // ends of template places that aren't in the rest of the code
  /** Finds some characters at or after `from`; -1 if they aren't there. */
  const find = (text: string, from: number, to: number) => {
    for (let i = from; i + text.length <= to; i++) if ([...text].every((x, k) => c(i + k) === x)) return i;
    return -1;
  };

  for (let i = 1; i < n; i++) {
    const [a, b] = [c(i - 1)!, c(i)!];
    if (!a.trim() || !b.trim()) continue; // the first character of a line, or its end
    const number = !units[i].gap && ((a === '.' && isDigit(b) && isDigit(c(i - 2)) && !units[i - 1].gap) || (b === '.' && isDigit(a) && isDigit(c(i + 1)) && !units[i + 1].gap));
    // Two characters that also stay apart without the space between them: a > that ends a type (list<list<int> >), one that
    // belongs to the operator before it (n-- > 0), C's "times what p points at" (a * *p), and x ? .5 : 1.
    const apart = units[i].gap && (a === '>' || (!units[i - 1].gap && pairs.has(`${c(i - 2)}${a}`)) || (a + b === '**' && /^(c|cpp|arduino|objectivec|go|rust)$/.test(language)) || (a + b === '?.' && isDigit(c(i + 1))));
    counts[i] = all || (isWord(a) && isWord(b)) || (pairs.has(a + b) && !apart) || number;
  }
  if (language === 'html' || language === 'xml') markup(0, n);
  else if (/^(css|sass|less)$/.test(language)) styles(0, n, language);
  else code(0, n, language);
  return context;

  /** Marks the texts in quotes between two places, in a language with code. */
  function code(from: number, to: number, lang: Language): void {
    for (let i = from; i < to; i++) {
      const pattern = /^(javascript|typescript|ruby|perl)$/.test(lang) ? patternEnd(i, to) : undefined;
      if (pattern !== undefined) for (; i < pattern; i++) counts[i + 1] = true;
      const end = textEnd(i, to, lang);
      if (end === undefined) continue;
      i = text(i, end, lang);
    }
  }

  /** If a pattern such as /["']/ starts here, whose quotes aren't those of a text, returns where its last / is. */
  function patternEnd(i: number, to: number): number | undefined {
    if (c(i) !== '/' || /^[/*]$/.test(c(i + 1) ?? '')) return undefined;
    const before = c(i - 1) === '\n' ? i - 1 : i; // after a value, it's a division
    if (!/^[(,=:[!&|?~{]?$/.test(c(before - 1) ?? '') && !/(^|[^\p{L}\p{N}_$.])return$|=>$/u.test(units.slice(Math.max(0, before - 7), before).map((u) => (u.gap ? ' ' : '') + u.c).join(''))) return undefined;
    let list = false; // in [ ], a / is only a character
    for (let k = i + 1; k < to && c(k) !== '\n'; k++) {
      if (c(k) === '\\') k++;
      else if (c(k) === '/' && !list) return k;
      else if (c(k) === '[' || c(k) === ']') list = c(k) === '[';
    }
    return undefined;
  }

  /** The same as code(), for JavaScript in a web page. */
  function script(from: number, to: number): void {
    context.script.fill(true, from, to);
    code(from, to, 'javascript');
  }

  /** If a text in quotes starts here, returns where its last quote is (of three, the first). */
  function textEnd(i: number, to: number, lang: Language): number | undefined {
    const q = c(i)!;
    const lines = q === '`' && /^(javascript|typescript|go)$/.test(lang);
    if (q !== '"' && q !== "'" && !lines) return undefined;
    if (lang === 'visualbasic' && q === "'") return undefined; // the start of a comment
    if (!units[i].gap && q === "'") {
      // Not the one in don't, x' or f(x)', unless the letters before it say what kind of text it is: f'…'.
      if (/^[)\]}]$/.test(c(i - 1) ?? '')) return undefined;
      if (isWord(c(i - 1)) && !(/^(python|dart|sql)$/.test(lang) && prefix(i))) return undefined;
    }
    if (/^(rust|ocaml|fsharp|scala)$/.test(lang) && q === "'") return c(i + 2) === "'" ? i + 2 : c(i + 1) === '\\' ? closingQuote(i + 1, q, to) : undefined; // else a lifetime or a type: 'a
    if (!lines && c(i + 1) === q && c(i + 2) === q) {
      const end = find(q + q + q, i + 3, to);
      return end < 0 ? undefined : end;
    }
    const signs = units.slice(Math.max(0, i - 2), i).map((u) => u.c).join(''); // C#'s $ and @
    if (lang === 'csharp' && /@\$?$/.test(signs)) return closingQuote(i + 1, q, to, true, false, true);
    const holes = (lang === 'csharp' && /\$$/.test(signs)) || (lang === 'python' && /f$|f[rt]$/i.test(signs) && prefix(i));
    return closingQuote(i + 1, q, to, lines, holes);
  }

  /** Says whether a quote comes right after the letters of a special text, such as f or rb. */
  function prefix(i: number): boolean {
    let start = i;
    while (start > 0 && isWord(c(start - 1)) && (start === i || !units[start].gap)) start--;
    return /^([bfrtu]{1,2}|u8|[$lscn])$/i.test(units.slice(start, i).map((u) => u.c).join(''));
  }

  /**
   * Finds the quote that ends a text, on the same line unless `lines` is set. Code inside ${…}, \(…) or, with `holes`,
   * {…} can have quotes of its own. In a `raw` text, a \ is only a character.
   */
  function closingQuote(from: number, q: string, to: number, lines = false, holes = false, raw = false): number | undefined {
    for (let i = from; i < to; i++) {
      if (c(i) === '\n' && !lines) return undefined;
      if (c(i) === '\\' && !raw) i = (language === 'swift' && c(i + 1) === '(' ? closingBracket(i + 1, to) : undefined) ?? i + 1;
      else if (c(i) === q) return i;
      else if (c(i) === '{' && (holes || /^[$#]$/.test(c(i - 1) ?? ''))) i = closingBracket(i, to) ?? i;
    }
    return undefined;
  }

  /** Finds the bracket that closes the one at `i`. */
  function closingBracket(i: number, to: number): number | undefined {
    const open = c(i);
    const close = open === '(' ? ')' : '}';
    let depth = 0;
    for (let k = i; k < Math.min(to, i + 4000); k++) { // thousands that are never closed would take long
      if (c(k) === open) depth++;
      else if (c(k) === close && --depth === 0) return k;
    }
    return undefined;
  }

  /** Marks a text from its first quote to its last one, and returns where that is. Code in brackets inside it stays code. */
  function text(from: number, end: number, lang: Language): number {
    const size = c(from + 1) === c(from) && end > from + 1 && c(from + 2) === c(from) && c(end + 1) === c(from) && c(end + 2) === c(from) ? 3 : 1;
    context.closing.set(from, end);
    if (!units[from].gap && (prefix(from) || c(from - 1) === '@')) counts[from] = true;
    for (let k = 0; k < size; k++) {
      context.opening[from + k] = from;
      context.opening[end + k] = from;
      if (k) counts[from + k] = counts[end + k] = true;
    }
    for (let i = from + size; i <= end; i++) {
      context.inText[i] = i < end;
      if (c(i - 1)?.trim() && c(i)?.trim()) counts[i] = true;
      const php = lang === 'php' && c(i) === '<' && c(i + 1) === '?' ? find('?>', i, end) : -1;
      const inside = php > 0 ? php : c(i) === '{' || (c(i) === '(' && c(i - 1) === { swift: '\\', julia: '$' }[lang]) ? closingBracket(i, end) : undefined;
      if (inside === undefined) continue;
      for (let k = i + 1; k <= inside; k++) counts[k] = all || (isWord(c(k - 1)) && isWord(c(k))) || (!!c(k)?.trim() && pairs.has(`${c(k - 1)}${c(k)}`));
      code(i + 1, inside, lang);
      i = inside;
    }
    return end + size - 1;
  }

  /** If a place that a page's template fills in starts here, such as {{ name }}, marks the code in it and returns where it ends. */
  function slot(i: number, to: number): number | undefined {
    const close = SLOTS[`${c(i)}${c(i + 1)}`];
    if (!close || units[i + 1].gap || unclosed.has(close)) return undefined;
    const end = find(close, i + 2, to);
    if (end < 0) unclosed.add(close); // looking again each time would take long
    if (end < 0 || end >= to) return undefined;
    counts[i + 1] = counts[end + 1] = true;
    code(i + 2, end, 'python');
    return end + 1;
  }

  /** Finds the quote that ends an attribute; what a template fills in can have quotes of its own. -1 if it isn't there. */
  function attributeEnd(from: number, q: string, to: number): number {
    for (let i = from; i < to; i++) {
      if (c(i) === q) return i;
      i = slot(i, to) ?? i;
    }
    return -1;
  }

  /** HTML: tags, the words between them, and the code in <script> and <style>. */
  function markup(from: number, to: number): void {
    /** Says whether a tag starts here. */
    const isTag = (i: number) => c(i) === '<' && !units[i + 1]?.gap && /^[\p{L}/!?]/u.test(c(i + 1) ?? '');
    let first = from;
    while (first < to && !isTag(first)) first++;
    // Lines without a tag, or with code before it, are from the middle of a <script> or a <style>, or of a long tag.
    const before = units.slice(from, first).map((u) => (u.gap ? ' ' : '') + u.c).join('').replace(/\{%.*?%\}|\{\{.*?\}\}/g, '').replace(/"[^"]*"/g, '""').replace(/^[\s}]+/, '');
    const isCode = /[=;{(]/.test(before);
    if (first === to || (isCode && !/>\s*$/.test(before))) {
      const css = /^([.#@*]|[^;{}=()]*\{|[\w-]+ ?:[^=]*;)/.test(before) && !/^(function|class|try|do|else|return|case|default)\b/.test(before);
      return css ? styles(from, to, 'css') : script(from, to);
    }
    if (isCode) script(from, (from = first));
    let words = from; // where the words since the last tag start
    let last = { name: '', closing: false }; // that tag
    for (let i = from; i < to; i++) {
      if (!isTag(i)) {
        if (i > words && c(i)?.trim() && c(i - 1)?.trim()) counts[i] = true;
        i = slot(i, to) ?? i;
        continue;
      }
      if (c(i + 1) === '!' && c(i + 2) === '-') {
        const end = find('-->', i, to); // a comment
        i = end < 0 ? to : end + 2;
        words = i + 1;
        continue;
      }
      const closing = c(i + 1) === '/';
      let k = i + (/^[/!?]$/.test(c(i + 1)!) ? 2 : 1);
      for (let x = i + 1; x <= k; x++) counts[x] = true;
      let name = '';
      while (k < to && /^[\p{L}\p{N}-]$/u.test(c(k)!) && (!name || !units[k].gap)) name += c(k++)!.toLowerCase();
      // "Hello <b>you</b> there": without the spaces, the words run together.
      if (i > words && !closing && INLINE.has(name)) counts[i] = true;
      if (i === words && i > from) counts[i] = false;
      // The tag's attributes, up to its >.
      for (; k < to && c(k) !== '>'; k++) {
        const end = /^["']$/.test(c(k)!) ? attributeEnd(k + 1, c(k)!, to) : -1;
        if (end < 0) continue;
        // In code, styles and lists, most spaces are a matter of taste. In a link or a text they aren't.
        let start = k - 1;
        while (/^[\p{L}\p{N}\-_@:*#.[\]()]$/u.test(c(start - 1) ?? '') && (c(start) === '=' || !units[start].gap)) start--;
        const attribute = units.slice(start, k).map((u) => u.c).join('');
        if (/^style=$/i.test(attribute)) styles(k + 1, end, 'css');
        else if (CODE_ATTRIBUTE.test(attribute)) code(k + 1, end, 'javascript');
        else {
          const loose = LIST_ATTRIBUTE.test(attribute);
          for (let x = k + 1; x < end; x++) {
            if (x > k + 1 && c(x)!.trim() && c(x - 1)!.trim()) counts[x] = !loose || (!/^[:;,=()]$/.test(c(x)!) && !/^[:;,=()]$/.test(c(x - 1)!));
            x = slot(x, end) ?? x;
          }
        }
        context.opening[k] = context.opening[end] = k;
        context.closing.set(k, end);
        for (let x = k + 1; x < end; x++) {
          context.inText[x] = true;
          if (context.opening[x] === x && c(x) !== c(k)) context.within.set(x, k);
        }
        if (isWord(c(end + 1))) counts[end + 1] = true;
        k = end;
      }
      i = k;
      words = k + 1;
      if (!closing && (name === 'script' || name === 'style')) {
        const end = find(`</${name}`, words, to);
        const stop = end < 0 ? to : end;
        if (name === 'style') styles(words, stop, 'css');
        else script(words, stop);
        i = stop - 1;
        words = stop;
      }
      last = { name, closing };
      if (last.closing && INLINE.has(last.name) && c(words)?.trim() && !isTag(words)) counts[words] = true;
    }
  }

  /** CSS: selectors, where .a .b and .a.b are different things, and values, where 5px -1px and 5px-1px are. */
  function styles(from: number, to: number, lang: Language): void {
    const comments: boolean[] = []; // by character
    let start = from;
    while (start < to) {
      if (c(start) === '\n') {
        start++;
        continue;
      }
      let end = start;
      let depth = 0;
      for (; end < to; end++) {
        const x = c(end)!;
        if (x === '/' && !units[end + 1]?.gap && (c(end + 1) === '*' || (c(end + 1) === '/' && lang !== 'css' && c(end - 1) !== ':'))) {
          const close = c(end + 1) === '*' ? find('*/', end + 2, to) : find('\n', end, to);
          const stop = close < 0 ? to : close + (c(close) === '\n' ? 0 : 1);
          comments[end] = true;
          while (end < stop) comments[++end] = true;
          if (end >= to) break;
        } else if (x === '"' || x === "'") {
          const close = closingQuote(end + 1, x, to);
          if (close !== undefined) end = text(end, close, lang);
        } else if (x === '(' || (x === '{' && c(end - 1) === '#')) depth++;
        else if (x === ')' || (x === '}' && depth)) depth--;
        else if (depth <= 0 && /^[{};]$/.test(x)) break;
      }
      const selector = c(end) === '{';
      let first = start; // after the comments in front
      while (first < end && (comments[first] || c(first) === '\n')) first++;
      let named = first + 1; // where the name of an @ rule ends: @media(…) is right too, but and(…) isn't
      while (isWord(c(named)) && !units[named].gap) named++;
      const rule = c(first) === '@' || (lang === 'less' && find('(@', first, end) >= 0); // or .box(@size: 5px)
      let inside = 0;
      for (let i = start; i < Math.min(end + 1, to); i++) {
        const [a, b] = [i > from ? c(i - 1) : undefined, c(i)!];
        if (b === '(' || b === '[') inside++;
        if (b === ')' || b === ']') inside--;
        if (comments[i] || !a?.trim() || !b.trim() || context.inText[i] || i === start || context.opening[i - 1] !== undefined || context.opening[i] !== undefined) continue;
        if (selector ? selectorGap(a, b, inside > 0 && b !== '[' && b !== '(', rule) && !(b === '(' && i === named && c(first) === '@') : valueGap(a, b)) counts[i] = true;
      }
      start = end + 1;
    }
  }

  /** Says whether a space between two characters counts in a selector, or in a line such as @media (…). */
  function selectorGap(a: string, b: string, inside: boolean, rule: boolean): boolean {
    if (/^[.#:@&]$/.test(a) && !(rule && a === ':')) return isWord(b) || b === ':' || b === '-';
    if (rule) return (b === '(' && isWord(a)) || (a === ')' && isWord(b)) || a === '-' || b === '-';
    if (/^[>+~,|(]$/.test(a) || /^[>+~,|{)\]]$/.test(b)) return false;
    return !inside || a === '-' || b === '-'; // [data-theme]
  }

  /** Says whether a space between two characters counts in a property or its value. */
  function valueGap(a: string, b: string): boolean {
    if (/^[:,(/*]$/.test(a) && /^[-+.]$/.test(b)) return false; // margin:-5px, 1/-1
    if (/^[-+.]$/.test(a) || /^[-+.]$/.test(b)) return true;
    if (b === '(') return isWord(a);
    if (a === '%') return isWord(b);
    return (b === '%' && isWord(a)) || (/^[#@]$/.test(a) && isWord(b));
  }
}
