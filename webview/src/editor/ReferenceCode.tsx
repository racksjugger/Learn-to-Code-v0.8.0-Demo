import { classHighlighter, highlightCode } from '@lezer/highlight';
import { useMemo, type ReactNode } from 'react';
import type { Language } from '../../../shared/lesson';
import { languageSupport } from './languages';

/** Shows the code to type, syntax-colored and not selectable or copyable, so it gets typed rather than pasted. */
export function ReferenceCode({ code, language, label = 'Code to type' }: { code: string; language: Language; label?: string }) {
  const parts = useMemo(() => {
    const out: ReactNode[] = [];
    const put = (text: string, classes: string) =>
      out.push(
        <span key={out.length} className={classes || undefined}>
          {text}
        </span>,
      );
    /** Puts all of the code without colors. */
    const plain = () => put(code, '');
    const parser = languageSupport(language, !/<[?a-z]/i.test(code))?.language.parser;
    if (!parser) plain();
    else {
      try {
        highlightCode(code, parser.parse(code), classHighlighter, put, () => put('\n', ''));
      } catch {
        out.length = 0; // thousands of brackets in each other are too deep for the highlighter
        plain();
      }
    }
    return out;
  }, [code, language]);
  const block = (e: { preventDefault(): void }) => e.preventDefault();
  return (
    <pre className="reference" aria-label={label} onCopy={block} onCut={block} onDragStart={block} onContextMenu={block}>
      {parts}
    </pre>
  );
}
