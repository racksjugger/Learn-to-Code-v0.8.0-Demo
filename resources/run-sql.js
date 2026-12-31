// Runs a lesson's SQL in an empty SQLite database in memory. Learn to Code starts it with
// Deno, sealed off: all it can do is read the lesson's folder. Most SQL videos use MySQL, so its everyday differences are
// put into SQLite's words first, and commands for the database server are skipped.
//   deno run … run-sql.js main.sql            shows each statement with its results
//   deno run … run-sql.js --check main.sql    prints only the statements that fail, as "main.sql:12: why"

const WORDS_WITH_BODY = /^\s*create\b(?:(?!\btable\b|\bview\b)[^;])*?\b(?:trigger|procedure|function|event)\b/i;
const NAMES_FOLLOW = /^(?:from|join|into|table|update|exists|insert|delete)$/i; // after these, #orders is one of SQL Server's tables

/** Splits SQL into words, texts, comments, spaces, line breaks and single characters. In MySQL, a \ in a text escapes the next character. */
function tokensOf(sql, escapes) {
  const texts = escapes ? String.raw`'(?:[^'\\]|\\[\s\S]|'')*(?:'|$)|"(?:[^"\\]|\\[\s\S]|"")*(?:"|$)` : `'(?:[^']|'')*(?:'|$)|"(?:[^"]|"")*(?:"|$)`;
  const body = /^[^\S\n]*delimiter\s/im.test(sql) ? '' : String.raw`(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1|`; // PostgreSQL's $$ … $$ around a function's code
  const found = sql.match(new RegExp(String.raw`${body}--[^\n]*|#[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|${texts}|${'`'}[^${'`'}]*(?:${'`'}|$)|\n|[^\S\n]+|[A-Za-z_]\w*|[\s\S]`, 'g')) ?? [];
  // MySQL's # comments. A # can also start a name (SQL Server) or an operator (PostgreSQL).
  let before = '';
  return found.flatMap((t) => {
    const name = t[0] === '#' && (/^#[A-Za-z_]\w*\.\w|^#>/.test(t) || NAMES_FOLLOW.test(before));
    if (t.trim()) before = t;
    return name ? ['#', ...tokensOf(t.slice(1), escapes)] : [t === '#' ? ' ' : t]; // a comment without words
  });
}

/** Splits SQL the way MySQL reads it, unless a text only ends when a \ is an ordinary character: 'C:\', or ESCAPE '\'. */
function readSql(sql) {
  const reads = [true, false].map((escapes) => ({ escapes, tokens: tokensOf(sql, escapes) }));
  /** True if a reading's last text has its closing quote. */
  const closed = ({ escapes, tokens }) => !/^['"]/.test(tokens.at(-1) ?? '') || (escapes ? /^(?:'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"\\]|\\[\s\S]|"")*")$/ : /^(?:'(?:[^']|'')*'|"(?:[^"]|"")*")$/).test(tokens.at(-1));
  return !closed(reads[0]) && closed(reads[1]) ? reads[1] : reads[0];
}

const GO_LINE = /^go[^\S\n]*\d*[^\S\n]*;?[^\S\n]*(?=\n|$)/i; // at the start of a line
/** True if a token is a comment. */
const isComment = (token) => /^(?:--|#.|\/\*)/.test(token);

/**
 * Splits SQL into its statements, each with the line it starts on. Comments between statements and empty statements are
 * left out, and a ; inside a text, a comment or a trigger's BEGIN … END doesn't end one. Lines for a database's own
 * window, such as "DELIMITER $$", "GO" or ".headers on", become statements of their own.
 */
export function splitSql(text) {
  const statements = [];
  let delimiter = ';';
  let line = 1;
  let at = 0; // where the token starts
  let skipTo = 0; // the tokens before this are already in a statement
  let from = -1; // where the current statement starts
  let fromLine = 0;
  let open = 0; // BEGIN and CASE without their END
  let last = '';
  const finish = (to) => {
    if (from >= 0) statements.push({ sql: text.slice(from, to).trim(), line: fromLine });
    from = -1;
    open = 0;
    last = '';
  };
  for (const t of readSql(text).tokens) {
    const here = at;
    at += t.length;
    const startLine = line;
    line += t.split('\n').length - 1;
    if (here < skipTo) continue;
    const comment = isComment(t);
    // SQL Server's window sends everything above a line with only GO.
    if (from >= 0 && /^go$/i.test(t) && /\n[^\S\n]*$/.test(text.slice(from, here)) && GO_LINE.test(text.slice(here))) finish(here);
    if (from < 0 && !comment && t.trim()) {
      const rest = text.slice(here);
      const own = /^(?:delimiter[^\S\n]+(\S+)|[.\\]\w)[^\n]*/i.exec(rest) ?? GO_LINE.exec(rest);
      if (own) {
        if (own[1]) delimiter = own[1];
        statements.push({ sql: own[0].trim(), line: startLine });
        skipTo = here + own[0].length;
        continue;
      }
      if (!text.startsWith(delimiter, here)) [from, fromLine] = [here, startLine];
    }
    if (text.startsWith(delimiter, here) && !comment && !open) {
      finish(here);
      skipTo = here + delimiter.length;
      continue;
    }
    if (from < 0 || comment || !t.trim()) continue;
    if (delimiter === ';' && /^[a-z]/i.test(t) && WORDS_WITH_BODY.test(text.slice(from, here))) {
      if (/^(begin|case)$/i.test(t) && !/^end$/i.test(last)) open++;
      else if (/^end$/i.test(t) && open) open--;
      else if (/^(if|loop|while|repeat)$/i.test(t) && /^end$/i.test(last)) open++; // END IF didn't close a BEGIN
    }
    last = t;
  }
  finish(text.length);
  return statements;
}

// Commands for the database server or its own window: there's nothing to do for them in a database in memory.
const SERVER_ONLY =
  /^(?:[.\\]\w|delimiter\b|go\s*\d*;?$|use\s|set\s|show\s|do\s|grant\s|revoke\s|flush\s|call\s|exec(?:ute)?\s|lock\s|unlock\s|source\s|(?:create|drop|alter)\s+(?:or\s+replace\s+|definer\s*=\s*\S+\s+)*(?:database|schema|user|role|login|procedure|function|event)\b)/i;
// Changes to a table that SQLite doesn't have. Without them, the rest of the program still works.
const TABLE_CHANGES = /^alter\s+table\s+\S+\s+(?:modify\b|auto_increment\b|alter\s+(?:column\s+)?\S+\s+(?:set|drop)\s+default\b|(?:add\s+(?:constraint\s+(?:\S+\s+)??)?|drop\s+)(?:foreign\s+key|primary\s+key|unique|check)\b|drop\s+(?:constraint|index)\s)/i;
const DATE_WORDS = { now: 'CURRENT_TIMESTAMP', getdate: 'CURRENT_TIMESTAMP', sysdate: 'CURRENT_TIMESTAMP', current_timestamp: 'CURRENT_TIMESTAMP', curdate: 'CURRENT_DATE', current_date: 'CURRENT_DATE', curtime: 'CURRENT_TIME', current_time: 'CURRENT_TIME' };

/** Writes a text the way SQLite reads it: there, a \ is an ordinary character, and only a second quote escapes a quote. */
function plainText(text) {
  return text[0] + text.slice(1, -1).replace(/\\(['"\\])/g, (_, c) => (c === text[0] ? c + c : c)) + text.at(-1);
}

/** Puts a statement into SQLite's words, or returns undefined for one that only a database server has. */
export function forSqlite(statement) {
  const { escapes, tokens } = readSql(statement);
  const texts = [];
  // Every text and quoted name becomes a number in the same quotes, so that nothing below changes what's in them.
  let sql = tokens
    .map((t) => {
      if (isComment(t)) return t.includes('\n') ? '\n' : ' ';
      if (t.length < 2 || !/^['"`]/.test(t)) return t;
      texts.push(escapes && t[0] !== '`' ? plainText(t) : t);
      return `${t[0]}${texts.length - 1}${t[0]}`;
    })
    .join('')
    .trim();
  /** Puts the texts back in their places. */
  const restored = (code) => code.replace(/(['"`])(\d+)\1/g, (_, quote, i) => texts[i]);
  const described = /^desc(?:ribe)?\s+(?:([`"])(\d+)\1|(\w+))$/i.exec(sql);
  if (described) return `SELECT name AS "Field", type AS "Type" FROM pragma_table_info('${(described[3] ?? texts[described[2]].slice(1, -1)).replace(/'/g, "''")}')`;
  if (/^show\s+tables$/i.test(sql)) return `SELECT name AS "Tables" FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'`;
  if (/^set\s+autocommit\s*=\s*(?:off|0)$/i.test(sql) || /^start\s+transaction\b/i.test(sql)) return 'BEGIN';
  if (/^set\s+autocommit\s*=\s*(?:on|1)$/i.test(sql)) return 'COMMIT'; // MySQL saves what's still open
  const transaction = /^(begin|commit|rollback)\s+(?:tran(?:saction)?|work)(?:\s+\w+)?$/i.exec(sql);
  if (transaction) return transaction[1].toUpperCase();
  if (SERVER_ONLY.test(sql) || TABLE_CHANGES.test(sql)) return undefined;
  const renamed = /^rename\s+table\s+(\S+)\s+to\s+(\S+)$/i.exec(sql);
  if (renamed) return restored(`ALTER TABLE ${renamed[1]} RENAME TO ${renamed[2]}`);
  sql = sql
    .replace(/^truncate\s+(?:table\s+)?/i, 'DELETE FROM ')
    .replace(/^(alter\s+table\s+\S+\s+add\s[^,]*?)\s+after\s+\S+$/i, '$1') // MySQL's place for a new column
    .replace(/^(drop\s+index\s+\S+)\s+on\s+\S+$/i, '$1')
    .replace(/^(create\s+trigger\b[\s\S]*?\bfor\s+each\s+row\s+)(?!begin\b|when\b)([\s\S]+)$/i, '$1BEGIN $2; END') // MySQL needs no BEGIN for a single command
    .replace(/\bdefault(?=\s*,)(?<=^insert\b[\s\S]*(?:\bvalues|\)\s*,)\s*\(\s*default)/gi, 'NULL') // the first column's value: an id that counts up
    .replace(/\bN(?=')/gi, '') // N'text' is SQL Server's way to write any letter
    .replace(/(?:\[dbo\]|\bdbo|\[public\]|\bpublic)\s*\.\s*(?=[\w[`"])/gi, '') // the usual place of a table in SQL Server and PostgreSQL
    .replace(/\b(\w+)\s*\(\s*\)/g, (all, name) => DATE_WORDS[name.toLowerCase()] ?? all);
  if (!/^create\s+(?:temp(?:orary)?\s+)?table\b/i.test(sql)) return restored(sql);
  return restored(
    sql
      .replace(/\benum\s*\([^()]*\)/gi, 'TEXT')
      .replace(/\b(n?varchar|varbinary)\s*\(\s*max\s*\)/gi, '$1') // SQL Server's way to say that it has no limit
      .replace(/\bon\s+update\s+current_timestamp\b/gi, '')
      .replace(/(?<=[\w"`]\s+)(?:big|small)?serial\b/gi, 'INTEGER') // after a column's name, which can be "serial" too
      // Only a column of exactly the type INTEGER counts up by itself in SQLite; any other stays empty.
      .replace(/\b(?:big|small|medium|tiny)?int(?:eger)?\b(?:\s*\(\s*\d+\s*\))?(?:\s+unsigned)?(?=[^,()]*\b(?:auto_increment|identity|generated)\b)/gi, 'INTEGER')
      .replace(/\bgenerated\s+(?:always|by\s+default)\s+as\s+identity\b/gi, '')
      .replace(/\bidentity\s*\(\s*\d+\s*,\s*\d+\s*\)|(?<=INTEGER\b[^,()]*)\bidentity\b/gi, '')
      .replace(/\)\s*(?:engine|auto_increment|default|charset|character\s+set|collate|comment|row_format)\b[^()]*$/i, ')') // MySQL's options after the last )
      .replace(/\bcomment\s*'\d+'|\bcharacter\s+set\s+\w+|\bcollate\s+utf8\w*/gi, '')
      .replace(/\bforeign\s+key\s+(?:\w+|`\d+`)(?=\s*\()/gi, 'FOREIGN KEY') // with a name
      .replace(/\bunique\s+(?:key|index)\b(?:\s+(?:\w+|`\d+`)(?=\s*\())?/gi, 'UNIQUE')
      .replace(/\bauto_increment\b/gi, ''),
  );
}

/** Writes a value the way a results table shows it. */
function shown(value) {
  if (value === null || value === undefined) return 'NULL';
  if (value instanceof Uint8Array) return `x'${[...value].map((b) => b.toString(16).padStart(2, '0')).join('')}'`;
  return String(value).replace(/\s+/g, ' ');
}

const MOST_ROWS = 200;

/** Draws a results table: the columns' names, then a line for each row. */
export function drawTable(names, rows) {
  const lines = [names, ...rows.slice(0, MOST_ROWS).map((row) => row.map(shown))];
  const widths = names.map((_, i) => Math.max(...lines.map((l) => [...l[i]].length)));
  const row = (cells) => `│ ${cells.map((c, i) => c + ' '.repeat(widths[i] - [...c].length)).join(' │ ')} │`;
  const rule = (left, middle, right) => left + widths.map((w) => '─'.repeat(w + 2)).join(middle) + right;
  const more = rows.length > MOST_ROWS ? [`… and ${rows.length - MOST_ROWS} more`] : [];
  return [rule('┌', '┬', '┐'), row(lines[0]), rule('├', '┼', '┤'), ...lines.slice(1).map(row), rule('└', '┴', '┘'), ...more].join('\n');
}

/** Runs the files' statements in order, in one database, and shows them with their results or only prints what fails. */
async function main(args) {
  const { DatabaseSync } = await import('node:sqlite');
  const check = args[0] === '--check';
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true }); // MySQL videos write "text" too
  let autocommit = true;
  let failed = 0;
  for (const file of check ? args.slice(1) : args) {
    for (const { sql, line } of splitSql(Deno.readTextFileSync(file).replace(/^\uFEFF/, ''))) {
      if (!check) console.log('\n%c%s', 'color: cyan', `> ${sql.replace(/\n\s*/g, '\n  ')}${/^(delimiter\b|go\s*\d*;?$|[.\\])/i.test(sql) ? '' : ';'}`); // %s: the SQL can have % signs
      const words = forSqlite(sql);
      // These settings make SQLite look for a folder, which can be on someone's server: Deno doesn't stop that.
      if (words === undefined || /(?:temp|data)_store_directory/i.test(words)) {
        console.log(check ? `skipped ${file}:${line}` : 'Skipped: only a database server has this.');
        continue;
      }
      if (/^set/i.test(sql)) autocommit = words !== 'BEGIN';
      if (words === 'BEGIN' && !/^begin/i.test(sql)) {
        try {
          db.exec('COMMIT'); // MySQL saves a transaction when the next one starts
        } catch {
          // there was none
        }
      }
      const ends = /^(?:commit|rollback)\b(?!.*\bto\b)/i.test(words);
      try {
        const statement = db.prepare(words); // never an empty one: Deno 2.9 crashes on that
        statement.setReadBigInts(true);
        const names = statement.columns().map((c) => c.name);
        if (names.length) {
          statement.setReturnArrays(true);
          const rows = statement.all();
          if (!check) console.log(rows.length ? `${drawTable(names, rows)}\n${rows.length} row${rows.length === 1 ? '' : 's'}` : 'No rows.');
        } else {
          const { changes } = statement.run();
          if (!check) console.log(/^(insert|update|delete|replace)\b/i.test(words) ? `OK, ${changes} row${Number(changes) === 1 ? '' : 's'} changed.` : 'OK.');
        }
      } catch (e) {
        if (ends && /no transaction is active/.test(e.message)) {
          if (!check) console.log('OK.');
        } else {
          failed++;
          if (check) console.log(`${file}:${line}: ${e.message.replace(/\s+/g, ' ')}`);
          else console.log('%c%s', 'color: red', `Line ${line}: ${e.message}`);
        }
      }
      if (ends && !autocommit) db.exec('BEGIN'); // MySQL starts the next transaction by itself
    }
  }
  if (failed && !check) console.log('\nThis SQL runs in SQLite. Some commands that only MySQL or another database has don’t work here.');
  if (failed) Deno.exit(1);
}

if (typeof Deno !== 'undefined' && import.meta.main) await main(Deno.args);
