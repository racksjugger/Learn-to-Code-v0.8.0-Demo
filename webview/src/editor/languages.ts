import { css, cssLanguage } from '@codemirror/lang-css';
import { html, htmlLanguage } from '@codemirror/lang-html';
import { javascript, javascriptLanguage } from '@codemirror/lang-javascript';
import type { Language } from '../../../shared/lesson';

/** Returns CodeMirror support for a lesson language; HTML tags don't auto-close, so learners type every tag. */
export function languageSupport(language: Language) {
  if (language === 'html') return html({ autoCloseTags: false });
  return language === 'css' ? css() : javascript();
}

/** Returns the parser used to color reference code. */
export function languageParser(language: Language) {
  return (language === 'html' ? htmlLanguage : language === 'css' ? cssLanguage : javascriptLanguage).parser;
}
