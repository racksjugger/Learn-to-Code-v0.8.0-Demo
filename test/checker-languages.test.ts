import { describe, expect, it } from 'vitest';
import { answerMatches } from '../shared/answers';
import { checkTyped } from '../shared/codeCheck';
import { indentUnitOf, LANGUAGE_TABLE } from '../shared/languages';

/** Returns "exact", "lenient", or the message for code that's refused. */
const check = (typed: string, expected: string, language: string) => {
  const result = checkTyped(typed, expected, language);
  return result.ok ? (result.lenient ? 'lenient' : 'exact') : result.message;
};

describe('typing rules by language', () => {
  it('judges the 8 cases of the first tests right', () => {
    const loop = 'for i in range(3):\n    print(i)';
    expect(check('for i in range(3):\nprint(i)', loop, 'python')).toBe('This line needs 4 spaces in front, and has none.');
    const block = 'while running:\n    guess = input()\n    if guess == answer:\n        running = False';
    expect(check('while running:\n    guess = input()\n    if guess == answer:\n    running = False', block, 'python')).toBe('This line needs 8 spaces in front, and has 4.');
    expect(check("print('Hi')", 'print("Hi")', 'python')).toBe('lenient');
    expect(check('char grade = "A";', "char grade = 'A';", 'c')).toMatch(/expected “'” but found “"”/);
    expect(check('int x = 5', 'int x = 5;', 'c')).toMatch(/Something is missing here. Next, type “;”/);
    expect(check('name = "Bro"', 'name="Bro"', 'bash')).toMatch(/expected “=” but found a space/);
    expect(check("echo 'Hello $name';", 'echo "Hello $name";', 'php')).toMatch(/expected “"” but found “'”/);
    expect(check('select * from employees;', 'SELECT * FROM employees;', 'sql')).toBe('lenient');
  });

  it('counts indentation only where it matters', () => {
    expect(check('int main() {\nreturn 0;\n}', 'int main() {\n    return 0;\n}', 'c')).toBe('exact');
    expect(check('main = do\nputStrLn "Hi"', 'main = do\n  putStrLn "Hi"', 'haskell')).toBe('This line needs 2 spaces in front, and has none.');
    expect(check('  - a\n- b', '- a\n- b', 'yaml')).toBe('This line needs no spaces in front, and has 2.');
    expect(check('func _ready():\n    print("Hi")', 'func _ready():\n\tprint("Hi")', 'gdscript')).toBe('This line needs 1 tab in front, and has 4 spaces.');
    // Blank lines and spaces at the ends of lines never count.
    expect(check('\nif x:  \n\n    y = 1\n', 'if x:\n    y = 1', 'python')).toBe('exact');
  });

  it('points at the first mistake, whichever kind it is', () => {
    const typed = 'if x:\n  y = 1\n  z = 2';
    expect(checkTyped(typed, 'if x:\n    y = 1\n    z = 2', 'python')).toMatchObject({ ok: false, offset: typed.indexOf('y') });
    // A line that's wrong in itself is reported as that, not as badly indented.
    expect(check('if x:\nprnt(y)', 'if x:\n    print(y)', 'python')).toMatch(/expected “i” but found “n”/);
    expect(check('if x:\n    z = 2', 'if x:\n    y = 1\n    z = 2', 'python')).toMatch(/expected “y” but found “z”/);
  });

  it('knows which spaces count in :not(…), in [data-…] and in a pattern’s text', () => {
    expect(check(":root:not( [data-theme='dark'] ) {", ":root:not([data-theme='dark']) {", 'css')).toBe('lenient');
    expect(check(":root[data -theme='dark'] {", ":root[data-theme='dark'] {", 'css')).toMatch(/^Check here/);
    expect(check("re.compile(r'\\( a+\\)')", "re.compile(r'\\(a+\\)')", 'python')).toMatch(/^Check here/);
  });

  it('takes <!DOCTYPE html> in any capitals, as HTML does, but not the rest of the page', () => {
    for (const typed of ['<!doctype html>', '<!Doctype HTML>']) expect(check(`${typed}\n<html>`, '<!DOCTYPE html>\n<html>', 'html')).toBe('lenient');
    expect(check('<!doctype html>\n<HTML>', '<!DOCTYPE html>\n<html>', 'html')).toMatch(/Capital letters matter/);
  });

  it('forgives capitals in SQL, PowerShell and others, but not inside quotes', () => {
    expect(check("select name from users where city = 'Paris';", "SELECT name FROM users WHERE city = 'Paris';", 'sql')).toBe('lenient');
    expect(check("SELECT name FROM users WHERE city = 'paris';", "SELECT name FROM users WHERE city = 'Paris';", 'sql')).toMatch(/Capital letters matter/);
    expect(check('write-host "Hi"', 'Write-Host "Hi"', 'powershell')).toBe('lenient');
    expect(check('BEGIN\n  WriteLn("Hi");\nEND.', 'begin\n  writeln("Hi");\nend.', 'pascal')).toBe('lenient');
    expect(check('Print("Hi")', 'print("Hi")', 'python')).toMatch(/Capital letters matter/);
  });

  it('forgives a missing semicolon only where the language does', () => {
    for (const language of ['javascript', 'typescript', 'go', 'kotlin', 'python']) expect(check('x = 1', 'x = 1;', language)).toBe('lenient');
    for (const language of ['c', 'cpp', 'java', 'csharp', 'php', 'rust', 'dart', 'css', 'sql', 'pascal']) expect(check('x = 1', 'x = 1;', language)).toMatch(/missing/);
  });

  it('counts spaces where they change the meaning, and never allows one inside an operator', () => {
    expect(check('if [$a = b]; then', 'if [ $a = b ]; then', 'bash')).toMatch(/expected a space/);
    expect(check('(+1 2)', '(+ 1 2)', 'scheme')).toMatch(/expected a space/);
    expect(check('key:value', 'key: value', 'yaml')).toMatch(/expected a space/);
    expect(check('int x=5;', 'int x = 5;', 'c')).toBe('lenient');
    expect(check('if (a = = b) {', 'if (a == b) {', 'javascript')).toBe('Check here: “==” is written without a space in it.');
    expect(check('x < - 5', 'x <- 5', 'r')).toBe('Check here: “<-” is written without a space in it.');
    expect(check('p- >next', 'p->next', 'c')).toMatch(/“->” is written without a space/);
    expect(check('a = -1', 'a=-1', 'python')).toBe('lenient'); // these two don't belong together
    expect(check('a - -b', 'a - -b', 'c')).toBe('exact');
  });

  it('accepts what it can’t judge in a language that isn’t in the table, but not other names', () => {
    expect(check("  io.println('Hi')", 'io.println("Hi");', 'Gleam')).toBe('lenient');
    expect(check('io.printn("Hi")', 'io.println("Hi")', 'Gleam')).toMatch(/expected “l” but found “n”/);
  });

  it('compares a short code answer without the indentation that all its lines share', () => {
    const code = (accepted: string[]) => ({ answerType: 'code' as const, accepted });
    expect(answerMatches('    x = 5', code(['x = 5']), 'python')).toBe(true);
    expect(answerMatches('if x:\n    y = 1', code(['  if x:\n      y = 1']), 'python')).toBe(true);
    expect(answerMatches('if x:\ny = 1', code(['if x:\n    y = 1']), 'python')).toBe(false);
    expect(answerMatches('int x = 5', code(['int x = 5;']), 'c')).toBe(true);
    expect(answerMatches('', code(['x = 5']), 'python')).toBe(false);
  });
});

/** Checks typed code against the expected code, both ways round, for pairs that mean different things. */
const differ = (language: string, pairs: [string, string][]) => {
  for (const [a, b] of pairs) for (const [typed, expected] of [[a, b], [b, a]]) expect([typed, expected, checkTyped(typed, expected, language).ok]).toEqual([typed, expected, false]);
};
/** The same for pairs that mean the same thing. */
const same = (language: string, pairs: [string, string][]) => {
  for (const [a, b] of pairs) for (const [typed, expected] of [[a, b], [b, a]]) expect([typed, expected, check(typed, expected, language)]).toEqual([typed, expected, 'lenient']);
};

describe('spaces that count', () => {
  it('counts them in texts, but not in code or in the code inside a text', () => {
    differ('python', [['print("Hello,World!")', 'print("Hello, World!")'], ['input("Your name:")', 'input("Your name: ")'], ['print("Приветмир")', 'print("Привет мир")']]);
    for (const [typed, expected] of [['f "{a}"', 'f"{a}"'], ["r '\\d'", "r'\\d'"]]) expect(checkTyped(typed, expected, 'python').ok).toBe(false);
    differ('c', [['printf("%d %d", a, b);', 'printf("%d%d", a, b);']]);
    differ('javascript', [['`Hi $ {name}`', '`Hi ${name}`'], ['`a:\nb,c`', '`a:\nb, c`']]);
    same('python', [['f"{a+b}"', 'f"{a + b}"'], ["f'{d[\"a\"]}'", 'f"{d[\'a\']}"']]);
    same('javascript', [['`${a+b}`', '`${ a + b }`'], ["say(x,'don\\'t')", "say(x, 'don\\'t')"]]);
    // An apostrophe isn't the start of a text, and neither is a type in Rust.
    same('javascript', [["a=1 // don't x", "a = 1 // don't x"]]);
    same('rust', [["fn a<'a,'b>(x:&'a str)", "fn a<'a, 'b>(x: &'a str)"]]);
  });

  it('keeps operators apart, and numbers and operators whole', () => {
    differ('c', [['a--b', 'a - -b'], ['a++b', 'a + +b'], ['y = x/*p;', 'y = x / *p;'], ['x & = 5;', 'x &= 5;']]);
    for (const typed of ['3 .14', '3. 14']) expect(checkTyped(typed, '3.14', 'c').ok).toBe(false);
    differ('r', [['x<-5', 'x < -5']]);
    differ('kotlin', [['b ? : 0', 'b ?: 0']]);
    same('javascript', [['x<-5', 'x < -5'], ['a=!b', 'a = !b'], ['a=-1', 'a = -1']]);
    expect(check('let a: Array<number>=[]', 'let a: Array<number> = []', 'typescript')).toBe('lenient');
    expect(check('a = = = b', 'a === b', 'javascript')).toMatch(/“===” is written without a space/);
  });

  it('knows the words of a web page from its tags', () => {
    differ('html', [['< p>Hi</p>', '<p>Hi</p>'], ['<p>Hi</ p>', '<p>Hi</p>'], ['< !DOCTYPE html>', '<!DOCTYPE html>'], ['<p>Hello,World</p>', '<p>Hello, World</p>'], ['<p>Hello<b>you</b></p>', '<p>Hello <b>you</b></p>'], ['<b>you</b>there', '<b>you</b> there'], ['<a href="https: //a.b">', '<a href="https://a.b">'], ['<img alt="Hi,you">', '<img alt="Hi, you">']]);
    same('html', [['<p> Hello </p>', '<p>Hello</p>'], ['<img src = "x" >', '<img src="x">'], ['<p style="color:red">', '<p style="color: red">'], ['<b onclick = "f(1,2)">', '<b onclick="f(1, 2)">'], ['<meta content="width=1,scale=2">', '<meta content="width=1, scale=2">'], ['<script>let a=1;</script>', '<script>let a = 1;</script>'], ['let a=1;', 'let a = 1;'], ['.a{color:red;}', '.a { color: red; }']]);
    differ('html', [['<style>. a { b: c; }</style>', '<style>.a { b: c; }</style>'], ['. a {', '.a {']]);
    expect(check('<p>Don"t</p>', "<p>Don't</p>", 'html')).toMatch(/expected “'” but found “"”/);
  });

  it('knows selectors and values in CSS', () => {
    differ('css', [['.card.title {', '.card .title {'], ['a :hover {', 'a:hover {'], ['a: hover {', 'a:hover {'], ['. card {', '.card {'], ['div#a {', 'div #a {'], ['@media screen and(max-width: 600px) {', '@media screen and (max-width: 600px) {'], ['width: calc(100%-20px);', 'width: calc(100% - 20px);'], ['margin: 5px-10px;', 'margin: 5px -10px;'], ['color: rgba (0, 0, 0, 1);', 'color: rgba(0, 0, 0, 1);'], ['font - size: 1px;', 'font-size: 1px;']]);
    // Also in an @ rule that isn't the first thing in the step.
    same('css', [['.a { b: c; }\n@media (max-width:600px){', '.a { b: c; }\n@media (max-width: 600px) {']]);
    differ('css', [['.a { b: c; }\n@media screen and(max-width: 600px) {', '.a { b: c; }\n@media screen and (max-width: 600px) {']]);
    same('css', [['.a>.b,.c{', '.a > .b, .c {'], ['color:red;', 'color: red;'], ['margin:-5px;', 'margin: -5px;'], ['li:nth-child(2n+1){', 'li:nth-child(2n + 1) {'], ['@media (max-width:600px){', '@media (max-width: 600px) {'], ["a{content:'x'}", 'a { content: "x" }']]);
  });

  it('takes CSS written tighter or looser, also after a comment', () => {
    const rule = (text: string) => `${text}\n  .a { b: c; }\n}`;
    same('css', [
      ['grid-column:1/-1;', 'grid-column: 1 / -1;'],
      ['margin:calc(var(--gap)*-1);', 'margin: calc(var(--gap) * -1);'],
      [rule('/* Phones */\n@media (max-width:600px){'), rule('/* Phones */\n@media (max-width: 600px) {')],
      ['@media(max-width: 600px) {', '@media (max-width: 600px) {'],
      ['li:not( :last-child ) {', 'li:not(:last-child) {'],
    ]);
    differ('css', [['/* Phones */\n@media screen and(max-width: 600px) {', '/* Phones */\n@media screen and (max-width: 600px) {'], ['/* Phones */\n.a :hover {', '/* Phones */\n.a:hover {']]);
    same('sass', [['// Phones\n@media (max-width:600px) {', '// Phones\n@media (max-width: 600px) {']]);
    same('less', [['.box(@size:5px) {', '.box(@size: 5px) {']]);
    same('html', [['<p style="grid-column:1/-1;color:red!important">', '<p style="grid-column: 1 / -1; color: red !important">'], ['<style>\n/* Phones */\n@media (max-width:600px) {', '<style>\n/* Phones */\n@media (max-width: 600px) {']]);
  });

  it('takes code in attributes, lists and template places as code, but not links and words', () => {
    same('html', [
      ['<b onclick="count=count+1">', '<b onclick="count = count + 1">'],
      ['<b onclick="if(a>1){go({b:1})}">', '<b onclick="if (a > 1) { go({ b: 1 }) }">'],
      [`<b onclick='say("Hi, you")'>`, `<b onclick="say('Hi, you')">`],
      ['<li v-for="(item,i) in items" :class="{on:i===1}" @click="n=i">', '<li v-for="(item, i) in items" :class="{ on: i === 1 }" @click="n = i">'],
      ['<iframe allow="autoplay;fullscreen">', '<iframe allow="autoplay; fullscreen">'],
      ['<polygon points="50, 0 100, 100"/>', '<polygon points="50,0 100,100" />'],
      ['<p>Hi {{name}}, {%if x==1%}you{%endif%}</p>', '<p>Hi {{ name }}, {% if x == 1 %}you{% endif %}</p>'],
      ['{%for a in b%}\n<li>{{a}}</li>\n{%endfor%}', '{% for a in b %}\n<li>{{ a }}</li>\n{% endfor %}'],
      [`<link href="{{url_for('static',filename='a.css')}}">`, `<link href="{{ url_for('static', filename='a.css') }}">`],
    ]);
    differ('html', [['<b onclick="say(\'Hi,you\')">', '<b onclick="say(\'Hi, you\')">'], ['<b onclick="say("hi")">', '<b onclick="say(\'hi\')">'], ['<p>{ { name }}</p>', '<p>{{ name }}</p>'], ['<p>{{ name }},you</p>', '<p>{{ name }}, you</p>']]);
    same('php', [['<a href="<?=$a?>">', '<a href="<?= $a ?>">']]);
  });

  it('finds the end of patterns and of texts with code or a \\ in them', () => {
    same('javascript', [[`return /['"]/.test(a)?'x':"y"`, `return /['"]/.test(a) ? "x" : 'y'`], [`x=>/"/.test(x)||y==='z'`, `x => /"/.test(x) || y === "z"`], ['a = b\n/c/d', 'a = b\n/ c / d']]);
    same('csharp', [['Say($"{(b?"x":"y")}, ok");', 'Say($"{(b ? "x" : "y")}, ok");'], ['var p=@"C:\\a\\"+b+"c";', 'var p = @"C:\\a\\" + b + "c";']]);
    differ('csharp', [['Say($"{(b ? "x" : "y")},ok");', 'Say($"{(b ? "x" : "y")}, ok");']]);
    same('swift', [['print("\\(b ?"d":"e")")', 'print("\\(b ? "d" : "e")")']]);
    same('julia', [['println("a $(b+c)")', 'println("a $(b + c)")']]);
    same('dart', [[`print("a \${b['c']}");`, `print('a \${b['c']}');`]]);
    same('sql', [["select n'Hi!', n'Yo!';", "SELECT N'Hi!', N'Yo!';"]]);
    same('visualbasic', [["dim a=1 'it's", "Dim a = 1 ' it's"]]);
  });

  it('takes operators that stay apart without the space between them', () => {
    for (const [typed, expected, language] of [['while(n-->0){', 'while (n-- > 0) {', 'java'], ['x=a&&&b;', 'x = a && &b;', 'c'], ['x=a**b;', 'x = a * *b;', 'c'], ['if (a<!b) {', 'if (a < !b) {', 'javascript'], ['a?.5:1', 'a ? .5 : 1', 'javascript']]) expect([typed, check(typed, expected, language)]).toEqual([typed, 'lenient']);
    expect(checkTyped('x = a**b', 'x = a * *b', 'python').ok).toBe(false);
  });
});

describe('quotes, semicolons and letters', () => {
  it('forgives the other quotes only in pairs that hold the same text', () => {
    differ('python', [["print('It's me')", 'print("It\'s me")']]);
    expect(checkTyped("print('It's me')", 'print("It\'s me")', 'python')).toMatchObject({ offset: 6 });
    differ('javascript', [["log(\"hi')", 'log("hi")']]);
    same('javascript', [["log('hi', '')", 'log("hi", "")']]);
    same('python', [["'''Hi'''", '"""Hi"""']]);
  });

  it('refuses a ; that cuts a line off, or that’s half of Bash’s ;;', () => {
    for (const line of ['if (x > 5)', 'for (const a of f(b))', '} else if (x)', 'const a = {', 'f(a,', 'const f = () =>', 'x = 1 +']) expect(checkTyped(`${line};`, line, 'javascript')).toMatchObject({ ok: false, offset: line.length });
    for (const line of ['if (x) go()', 'i++', '}', '} while (x)', 'f(a)', 'a = \'b\'']) expect(check(`${line};`, line, 'javascript')).toBe('lenient');
    expect(check('if x:;', 'if x:', 'python')).toMatch(/no “;” at the end/);
    expect(check('a) ls ;', 'a) ls ;;', 'bash')).toBe('Check here: expected “;” but found only one.');
    expect(check('a = b\n(c)', 'a = b;\n(c);', 'javascript')).toMatch(/It’s needed here/);
  });

  it('refuses a ; in front of a line that goes on, and one more or less inside a text', () => {
    for (const next of ['  .then(show);', '  ? a : b;', ');', '  && b;']) expect(checkTyped(`load();\n${next}`, `load()\n${next}`, 'javascript')).toMatchObject({ ok: false, offset: 6 });
    expect(check('x = [\n    1;\n]', 'x = [\n    1\n]', 'python')).toMatch(/no “;” at the end/);
    expect(check('cd a;\n./b.sh', 'cd a\n./b.sh', 'bash')).toBe('lenient');
    differ('javascript', [['x = `a;\nb`;', 'x = `a\nb`;']]);
  });

  it('forgives a missing ; in the JavaScript of a web page too, but not in its CSS', () => {
    const page = '<script>\n  let a = 1;\n  show(a);\n</script>';
    same('html', [['<script>\n  let a = 1\n  show(a)\n</script>', page], ['  show(a)\n  b()', '  show(a);\n  b();']]);
    expect(check('<script>\n  let a = \n', page, 'html')).toMatch(/Next, type “1;”/);
    expect(check('<script>\n  let a = 1', page, 'html')).toMatch(/a new line: “show\(a\);”/);
    expect(check('<script>\n  a = b\n  [1].map(c)', '<script>\n  a = b;\n  [1].map(c);', 'html')).toMatch(/expected “;”/);
    expect(check('<script>\n  if (a) {;\n  }', '<script>\n  if (a) {\n  }', 'html')).toMatch(/found “;”/);
    differ('html', [['<style>\n  .a {\n    b: c\n  }\n</style>', '<style>\n  .a {\n    b: c;\n  }\n</style>']]);
  });

  it('doesn’t take the quotes in a pattern for those of a text', () => {
    same('javascript', [[`s.replace(/"/g,'&quot;').replace(/'/g,'&#39;')`, `s.replace(/"/g, "&quot;").replace(/'/g, "&#39;")`], ['a = b/c + d/2', 'a = b / c + d / 2']]);
    differ('javascript', [['s.split(/a,b/)', 's.split(/a, b/)']]);
  });

  it('names what was really typed, and says how to type what isn’t on a keyboard', () => {
    expect(check("x = '1'", 'x = 1', 'javascript')).toBe('Check here: expected “1” but found “\'”.');
    expect(check('SELECT NAME', 'SELECT id', 'sql')).toBe('Check here: expected “i” but found “N”.');
    expect(check('print(’hi’)', "print('hi')", 'python')).toMatch(/They look alike/);
    expect(check('print（1）', 'print(1)', 'python')).toMatch(/They look alike/);
    expect(check('say("x")', 'say("🎉")', 'javascript')).toMatch(/expected “🎉” but found “x”.*Windows key/);
    expect(check('<p>', '<p>©', 'html')).toMatch(/Next, type “©”.*Windows key/);
    expect(check('print("e\u0301")', 'print("é")', 'python')).toBe('exact'); // two ways to write one letter
    expect(check('x = 1', 'x\u200b = 1', 'python')).toBe('exact'); // a character that can't be seen
    expect(check("<p>Don't</p>", '<p>Don’t</p>', 'html')).toBe('lenient'); // or typed
  });

  it('marks the place where something is missing, extra or on the wrong line', () => {
    const at = (typed: string, expected: string) => { const r = checkTyped(typed, expected, 'javascript'); return r.ok ? -1 : r.offset; };
    expect(at('a();', 'a();\nb();')).toBe(4); // after the ;
    expect(at('let a = ', 'let a = 1;')).toBe(8); // after the space
    expect(at('a();\nb();', 'a();')).toBe(5); // the extra line
    expect(at('let a = 1 2', 'let a = 1')).toBe(10);
    expect(at('a(); b();', 'a();\nb();')).toBe(5);
    expect(check('x = 1;', 'x = 1 + 2;', 'javascript')).toBe('Check here: expected “+” but found “;”.');
  });
});

describe('one level of indentation', () => {
  it('follows the code, or the language when the code doesn’t show it', () => {
    expect(indentUnitOf('def a():\n  return 1', 'python')).toBe('  ');
    expect(indentUnitOf('def a():\n    if b:\n        return 1', 'python')).toBe('    ');
    expect(indentUnitOf('func main() {\n\tfmt.Println("Hi")\n}', 'go')).toBe('\t');
    expect(indentUnitOf('x = 1\ny = 2', 'python')).toBe('    ');
    expect(indentUnitOf('', 'go')).toBe('\t');
    expect(indentUnitOf('<ul>\n   <li>\n', 'html')).toBe('   ');
    expect(indentUnitOf('', 'Gleam')).toBe('    ');
    for (const l of LANGUAGE_TABLE) expect(indentUnitOf('', l.id)).toMatch(/^(\t| {2}| {4})$/);
  });
});
