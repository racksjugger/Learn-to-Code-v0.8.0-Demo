import { describe, expect, it } from 'vitest';
import { answerMatches, normalizeText } from '../shared/answers';

const text = (accepted: string[]) => ({ answerType: 'text' as const, accepted });
const code = (accepted: string[]) => ({ answerType: 'code' as const, accepted });

describe('short answers checked on this computer', () => {
  it('ignores case, spacing, end punctuation, a leading article and a trailing ()', () => {
    expect(normalizeText('  The   Main Axis.  ')).toBe('main axis');
    expect(answerMatches('ROW', text(['row']), 'css')).toBe(true);
    expect(answerMatches('"row"!', text(['row']), 'css')).toBe(true);
    expect(answerMatches('the push() ', text(['push']), 'javascript')).toBe(true);
    expect(answerMatches('an array', text(['array']), 'javascript')).toBe(true);
    expect(answerMatches('column', text(['row']), 'css')).toBe(false);
    expect(answerMatches('   ', text(['row']), 'css')).toBe(false);
  });

  it('matches any accepted answer', () => {
    expect(answerMatches('cross axis', text(['the cross axis', 'cross']), 'css')).toBe(true);
  });

  it('checks code like typed code: spacing and quotes are lenient, a missing ; never matters, names are exact', () => {
    expect(answerMatches('display:flex', code(['display: flex;']), 'css')).toBe(true);
    expect(answerMatches('display: flex;', code(['display: flex']), 'css')).toBe(true);
    expect(answerMatches("el.classList.add('done')", code(['el.classList.add("done");']), 'javascript')).toBe(true);
    expect(answerMatches('Display: flex', code(['display: flex']), 'css')).toBe(false);
    expect(answerMatches('display: block', code(['display: flex']), 'css')).toBe(false);
    expect(answerMatches('', code(['display: flex']), 'css')).toBe(false);
  });

  it('knows an answer that is only punctuation', () => {
    expect(answerMatches(';', text(['semicolon', ';']), 'c')).toBe(true);
    expect(answerMatches(' : ', text(['a colon', ':']), 'python')).toBe(true);
    expect(answerMatches('()', text(['()']), 'python')).toBe(true);
    expect(answerMatches(':', text([';']), 'c')).toBe(false);
    expect(answerMatches(';', text(['row']), 'css')).toBe(false);
    expect(answerMatches(';', code([';']), 'c')).toBe(true);
    expect(answerMatches(' ; ', code(['&', ';']), 'c')).toBe(true);
    expect(answerMatches(';', code(['&']), 'c')).toBe(false);
    expect(answerMatches('&', code(['&']), 'c')).toBe(true);
    expect(answerMatches('  ', code([';']), 'c')).toBe(false);
  });
});
