import { describe, expect, it } from 'vitest';
import type { Question, Step } from '../shared/lesson';
import { replay } from '../shared/replay';
import type { askClaude } from '../src/claude/client';
import type { QuestionOut } from '../src/claude/prompts';
import { checkQuestions, type CheckJob } from '../src/pipeline/concepts';
import { lessonMinutes } from '../src/pipeline/fit';
import { givesAway, interleave, toQuestion, type Draft, type PlannedTopic } from '../src/pipeline/questions';
import { Tracker } from '../src/pipeline/status';
import { buildSteps, type ProjectFile } from '../src/pipeline/steps';
import { quoteFound, type TimedLine } from '../src/pipeline/transcript';

/** A question as Claude returns it, with the fields not under test filled in. */
const out = (q: Partial<QuestionOut>): QuestionOut => ({
  kind: 'choice',
  prompt: 'Which value stacks items from top to bottom?',
  code: '',
  language: 'css',
  options: [],
  answer: 0,
  answerType: 'text',
  accepted: [],
  hint: 'Columns run up and down.',
  explanation: 'column runs top to bottom.',
  quote: 'flex direction column stacks them',
  ...q,
});
const options = (...texts: string[]) => texts.map((text) => ({ text, why: `why ${text}` }));

describe('turning Claude’s questions into lesson questions', () => {
  it('keeps a good multiple-choice question, with its snippet', () => {
    const made = toQuestion(out({ options: options('row', 'column', 'wrap'), answer: 1, code: '.box {\n  display: flex;\n}\n\n' }));
    expect(made).toEqual({
      question: { kind: 'choice', prompt: 'Which value stacks items from top to bottom?', hint: 'Columns run up and down.', language: 'css', code: '.box {\n  display: flex;\n}', options: options('row', 'column', 'wrap'), answer: 1 },
    });
  });

  it('refuses broken multiple choice: answer out of range, repeated or empty options, too few', () => {
    expect(toQuestion(out({ options: options('row', 'column'), answer: 2 }))).toEqual({ problem: 'its answer isn’t one of its options' });
    expect(toQuestion(out({ options: options('row', ' row '), answer: 0 }))).toEqual({ problem: 'it repeats an option' });
    expect(toQuestion(out({ options: options('row', ' '), answer: 0 }))).toEqual({ problem: 'it has an empty option' });
    expect(toQuestion(out({ options: options('row'), answer: 0 }))).toEqual({ problem: 'it has 1 options' });
    expect(toQuestion(out({ prompt: '  ', options: options('a', 'b') }))).toEqual({ problem: 'it has no question' });
  });

  it('keeps options that differ only in their capital letters, which mean something in most languages', () => {
    const made = toQuestion(out({ prompt: 'Which name makes a constant?', language: 'ruby', options: options('`$name`', '`name`', '`Name`'), answer: 2 }));
    expect(made).toMatchObject({ question: { options: [{ text: '`$name`' }, { text: '`name`' }, { text: '`Name`' }], answer: 2 } });
  });

  it('keeps a short answer’s accepted answers without blanks or repeats, and refuses one without any', () => {
    const made = toQuestion(out({ kind: 'short', answerType: 'code', accepted: ['display: flex;', ' display: flex; ', '', 'display:flex'] }));
    expect(made).toMatchObject({ question: { kind: 'short', answerType: 'code', accepted: ['display: flex;', 'display:flex'] } });
    expect(toQuestion(out({ kind: 'short', accepted: [' '] }))).toEqual({ problem: 'it has no accepted answer' });
  });
});

describe('topic by topic order', () => {
  const question = (prompt: string) => ({ question: { kind: 'short' as const, prompt, answerType: 'text' as const, accepted: ['x'], hint: '' }, explanation: `about ${prompt}` });
  const topics: PlannedTopic[] = [
    { id: 1, title: 'Containers', learn: 'learn 1', timestamp: 10, questions: [question('q1')] },
    { id: 2, title: 'Direction', learn: 'learn 2', timestamp: 60, questions: [] },
    { id: 3, title: 'Justify', learn: 'learn 3', timestamp: 120, questions: [question('q3a'), question('q3b')] },
    { id: 4, title: 'Wrap', learn: 'learn 4', questions: [question('q4')] },
  ];
  const files: ProjectFile[] = [{ path: 'style.css', language: 'css', lines: ['.box {', '  display: flex;', '  flex-direction: row;', '  justify-content: center;', '}'] }];

  /** Describes steps compactly: learn cards as L<topic>, code steps as C<topic>, questions by prompt. */
  const shape = (steps: Step[]) => steps.map((s) => (s.type === 'explain' ? `L${s.topic}` : s.type === 'question' ? s.question!.prompt : `C${s.topic}`));

  it('puts each topic’s learn card, code and questions together, and numbers the steps', () => {
    const { steps: code } = buildSteps(
      files,
      [
        { file: 'style.css', lines: [{ from: 1, to: 2 }, { from: 5, to: 5 }], explanation: 'container', topic: 1 },
        { file: 'style.css', lines: [{ from: 3, to: 3 }], explanation: 'direction', topic: 2 },
        { file: 'style.css', lines: [{ from: 4, to: 4 }], explanation: 'justify', topic: 3 },
      ],
      300,
    );
    expect(code.map((s) => s.topic)).toEqual([1, 2, 3]); // buildSteps keeps the planned topic
    const steps = interleave(code, topics);
    expect(shape(steps)).toEqual(['L1', 'C1', 'q1', 'L2', 'C2', 'L3', 'C3', 'q3a', 'q3b', 'L4', 'q4']);
    expect(steps.map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    // Code steps get their topic's time; learn and question steps don't touch the files, so replay still rebuilds them.
    expect(steps.filter((s) => s.type === 'add' || s.type === 'new_file').map((s) => s.timestamp)).toEqual([10, 60, 120]);
    expect(replay(steps).get('style.css')).toEqual(files[0].lines);
  });

  it('keeps a step that goes back to an earlier topic in the current one, so the typing order never changes', () => {
    const { steps: code } = buildSteps(
      files,
      [
        { file: 'style.css', lines: [{ from: 1, to: 2 }, { from: 5, to: 5 }], explanation: 'a', topic: 2 },
        { file: 'style.css', lines: [{ from: 3, to: 4 }], explanation: 'b', topic: 1 },
      ],
      300,
    );
    expect(shape(interleave(code, topics))).toEqual(['L1', 'q1', 'L2', 'C2', 'C2', 'L3', 'q3a', 'q3b', 'L4', 'q4']);
  });

  it('makes a lesson of learn cards and questions when there is no example code', () => {
    expect(shape(interleave([], topics))).toEqual(['L1', 'q1', 'L2', 'L3', 'q3a', 'q3b', 'L4', 'q4']);
  });

  it('estimates minutes from the code, the steps, the questions and the learn cards', () => {
    const steps = interleave([], topics);
    expect(lessonMinutes(steps)).toBe(5); // never under 5
    const many = interleave([], Array.from({ length: 8 }, (_, i) => ({ ...topics[2], id: i + 1, questions: Array.from({ length: 3 }, () => question('q')) })));
    const code = { id: 99, type: 'add' as const, file: 'a.js', code: 'x'.repeat(699), explanation: '' };
    expect(lessonMinutes([...many, code])).toBe(Math.round(10 + 0.4 + 24 * 0.8 + 8 * 0.5));
  });
});

describe('checking the questions', () => {
  const lines: TimedLine[] = [
    { t: 0, text: 'Flex direction sets which way the items go.', exact: true },
    { t: 10, text: 'The default value is row, so they line up', exact: true },
    { t: 14, text: 'from left to right.', exact: true },
    { t: 20, text: 'Column stacks the items from the top to the bottom.', exact: true },
  ];

  it('finds a quote only when at least 6 of its words appear in a row, across lines and punctuation', () => {
    expect(quoteFound(lines, 'the default value is row, so they line up from left')).toBe(true);
    expect(quoteFound(lines, 'COLUMN stacks the items from the top')).toBe(true);
    expect(quoteFound(lines, 'the default value is column')).toBe(false); // 4 words, not all in a row
    expect(quoteFound(lines, 'the presenter really loves flexbox more than anything')).toBe(false);
    expect(quoteFound(lines, 'row')).toBe(false); // too short to count
  });

  it('looks through a course of many hours only once, however many quotes there are', () => {
    const course: TimedLine[] = Array.from({ length: 10_000 }, (_, i) => ({ t: i * 5, text: `and then we add item ${i} to the list of the things`, exact: true }));
    for (let i = 0; i < 40; i++) expect(quoteFound(course, `we add item ${i * 250} to the list`)).toBe(true); // took a second for each one
  });

  it('spots a short answer given away in its own question, as whole words', () => {
    expect(givesAway({ prompt: 'Type the default value, row, of flex-direction.', accepted: ['row'] })).toBe(true);
    expect(givesAway({ prompt: 'What does display: flex do to a box?', accepted: ['display: flex;'] })).toBe(true);
    expect(givesAway({ prompt: 'What is the default value of flex-direction?', accepted: ['row'] })).toBe(false);
    expect(givesAway({ prompt: 'Which arrow goes up?', accepted: ['row'] })).toBe(false); // "row" inside "arrow" doesn't count
    expect(givesAway({ prompt: 'Что такое main?', accepted: ['функция main'] })).toBe(false); // a lesson request can ask for another alphabet
    expect(givesAway({ prompt: 'Напишите слово «Функция».', accepted: ['функция'] })).toBe(true);
  });

  /** A draft question: its number, topic 1, Claude's version and the lesson's. */
  const draft = (id: number, q: Partial<QuestionOut>): Draft => {
    const o = out(q);
    return { id, topic: 1, out: o, question: (toQuestion(o) as { question: Question }).question };
  };
  const drafts = [
    draft(1, { prompt: 'Which value stacks items from top to bottom?', options: options('row', 'column', 'wrap'), answer: 1, quote: 'column stacks the items from the top' }),
    draft(2, { prompt: 'What is the default flex-direction?', options: options('column', 'row', 'wrap'), answer: 0, quote: 'the default value is row so they line up' }), // planted wrong key
    draft(3, { prompt: 'Which property sets the way items go?', options: options('flex-direction', 'align-items'), answer: 0, quote: 'the presenter really loves flexbox more than anything' }), // invented quote
    draft(4, { kind: 'short', prompt: 'Type the default value, row, of flex-direction.', answerType: 'text', accepted: ['row'], quote: 'the default value is row so they line up' }), // giveaway
  ];
  const right = { 1: { choice: 2, answer: '' }, 2: { choice: 2, answer: '' }, 3: { choice: 1, answer: '' }, 4: { choice: 0, answer: 'row' } };
  const answers = (ids: number[]) => ({ answers: ids.map((id) => ({ id, ...right[id as 1 | 2 | 3 | 4] })) });
  const fix = (id: number, q: Partial<QuestionOut>, drop = false) => ({ id, drop, question: { ...drafts[id - 1].out, ...q } });

  /** Runs the checks with recorded replies for each call (by label), returning the result and the calls made. */
  async function run(replies: Record<string, unknown[]>) {
    const calls: string[] = [];
    const ask = (async (req: { label: string }) => {
      calls.push(req.label);
      const data = replies[req.label]?.shift();
      if (data instanceof Error) throw data;
      return { data, model: 'test', tokensIn: 0, tokensOut: 0, seconds: 0 };
    }) as unknown as typeof askClaude;
    const job: CheckJob = {
      model: 'opus',
      checkModel: 'haiku',
      t: new Tracker(() => {}, { write: 'Write the lesson', save: 'Save the lesson' }),
      details: { title: 'Flexbox', channel: 'Test', description: '', durationSec: 60 },
      claude: { claudePath: 'claude' },
      claudeFast: { claudePath: 'claude' },
      log: () => {},
      timed: (_key, _fallback, _from, _to, work) => work,
      ask,
    };
    return { ...(await checkQuestions(job, drafts, lines)), calls };
  }

  it('catches a planted wrong key, an invented quote and a giveaway; fixes the first two and drops the third', async () => {
    const result = await run({
      'second answers': [answers([1, 2, 3, 4]), answers([2, 3])],
      'fix questions': [{ questions: [fix(2, { answer: 1 }), fix(3, { quote: 'flex direction sets which way the items go' }), fix(4, {}, true)] }],
    });
    expect(result.calls).toEqual(['second answers', 'fix questions', 'second answers']);
    expect(result.kept.map((d) => d.id)).toEqual([1, 2, 3]);
    expect(result.kept[1].question).toMatchObject({ kind: 'choice', answer: 1 });
    expect(result.checks).toEqual({ questions: 3, quoted: 3, agreed: 3, rewritten: 2, dropped: 1 });
  });

  it('drops a fixed question that still disagrees with the second answer, and keeps one whose quote still isn’t found', async () => {
    const result = await run({
      'second answers': [answers([1, 2, 3, 4]), answers([2, 3])],
      'fix questions': [{ questions: [fix(2, { prompt: 'What is the default direction?' }), fix(3, {})] }], // the key is still wrong; the quote is still made up
    });
    expect(result.kept.map((d) => d.id)).toEqual([1, 3]);
    expect(result.checks).toEqual({ questions: 2, quoted: 1, agreed: 2, rewritten: 1, dropped: 2 });
  });

  it('keeps the questions unchecked when the second answer can’t be had', async () => {
    const result = await run({ 'second answers': [new Error('usage limit')] });
    expect(result.kept).toHaveLength(4);
    expect(result.checks).toBeUndefined();
  });
});
