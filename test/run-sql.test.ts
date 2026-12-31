// Reading the SQL of a lesson (resources/run-sql.js): most SQL videos use MySQL, SQL Server or PostgreSQL, and their
// everyday ways to write things have to work in SQLite too.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkCode, findToolchain, type FindOptions } from '../src/code/check';
import { exec, type Job } from '../src/code/common';
import { toolchainOf } from '../src/code/toolchains';

const RESOURCES = path.join(__dirname, '..', 'resources');
const o: FindOptions = { languagePaths: () => ({}), resources: RESOURCES };
const { splitSql, forSqlite } = (await import(pathToFileURL(path.join(RESOURCES, 'run-sql.js')).href)) as { splitSql: (text: string) => { sql: string; line: number }[]; forSqlite: (sql: string) => string | undefined };
/** Splits SQL and returns only the statements' text. */
const split = (text: string) => splitSql(text).map((s) => s.sql);

describe('splitting SQL into statements', () => {
  it('doesn’t end one inside a text, a comment or a body', () => {
    expect(splitSql("-- the user's\nSELECT ';'; /* ; */\n\nSELECT 2")).toEqual([{ sql: "SELECT ';'", line: 2 }, { sql: 'SELECT 2', line: 4 }]);
    expect(split('CREATE TRIGGER g AFTER INSERT ON t BEGIN UPDATE t SET n = CASE WHEN 1 THEN 1 END; SELECT 1; END;\nSELECT 2;')).toHaveLength(2);
    expect(split('DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; END $$\nDELIMITER ;\nCALL p();')).toEqual(['DELIMITER $$', 'CREATE PROCEDURE p() BEGIN SELECT 1; END', 'DELIMITER ;', 'CALL p()']);
  });

  it('keeps PostgreSQL’s functions whole', () => {
    expect(split("CREATE FUNCTION f() RETURNS int AS $$\nBEGIN\n  RETURN 1; -- it's\nEND;\n$$ LANGUAGE plpgsql;\nDO $x$ BEGIN PERFORM f(); END $x$;\nSELECT $1;").map((s) => s.slice(0, 8))).toEqual(['CREATE F', 'DO $x$ B', 'SELECT $']);
    expect(forSqlite('DO $$ BEGIN PERFORM f(); END $$')).toBeUndefined();
  });

  it('ends one at SQL Server’s GO, on a line of its own', () => {
    expect(splitSql('SELECT 1\nGO\nSELECT 2;\r\ngo 5\r\nSELECT go FROM t')).toEqual([{ sql: 'SELECT 1', line: 1 }, { sql: 'GO', line: 2 }, { sql: 'SELECT 2', line: 3 }, { sql: 'go 5', line: 4 }, { sql: 'SELECT go FROM t', line: 5 }]);
  });

  it('reads \\ as MySQL does, unless a text would never end that way', () => {
    expect(split("SELECT 'It\\'s; ok'; SELECT 2;")).toEqual(["SELECT 'It\\'s; ok'", 'SELECT 2']);
    expect(split("SELECT 'C:\\'; SELECT 2;")).toEqual(["SELECT 'C:\\'", 'SELECT 2']);
    expect(split("SELECT a LIKE '\\%' ESCAPE '\\'; SELECT 'b';")).toHaveLength(2);
  });
});

describe('SQL in SQLite’s words', () => {
  it('keeps what’s in texts, whatever is in there', () => {
    expect(forSqlite(`INSERT INTO t VALUES ('It\\'s', "It's", "say \\"hi\\"", 'a\\\\', 'now()', NOW())`)).toBe(`INSERT INTO t VALUES ('It''s', "It's", "say ""hi""", 'a\\', 'now()', CURRENT_TIMESTAMP)`);
    expect(forSqlite("SELECT 'C:\\'")).toBe("SELECT 'C:\\'");
  });

  it('leaves out comments, but not SQL Server’s #tables', () => {
    expect(forSqlite("CREATE TABLE t (\n  id INT AUTO_INCREMENT, -- the user's\n  n INT #how many\n)")).toMatch(/^CREATE TABLE t \(\s+id INTEGER ,\s+n INT\s+\)$/);
    expect(split('#\n# a\nSELECT 1; #\nSELECT 2')).toEqual(['SELECT 1', 'SELECT 2']);
    expect(split('#1.Make it; now\nSELECT 1;')).toEqual(['SELECT 1']);
    expect(forSqlite('SELECT * FROM #temp WHERE #temp.id = 1')).toBe('SELECT * FROM #temp WHERE #temp.id = 1');
  });

  it('knows how SQL Server and MySQL write tables and transactions', () => {
    expect(forSqlite("INSERT INTO [dbo].[t] VALUES (N'é')")).toBe("INSERT INTO [t] VALUES ('é')");
    expect(forSqlite('SELECT * FROM dbo.t')).toBe('SELECT * FROM t');
    expect(['BEGIN TRAN', 'COMMIT TRANSACTION work1', 'ROLLBACK TRAN', 'START TRANSACTION', 'SET autocommit = 0', 'SET AUTOCOMMIT = ON', 'ROLLBACK TO SAVEPOINT a'].map(forSqlite)).toEqual(['BEGIN', 'COMMIT', 'ROLLBACK', 'BEGIN', 'BEGIN', 'COMMIT', 'ROLLBACK TO SAVEPOINT a']);
    for (const options of ['ENGINE=InnoDB DEFAULT CHARSET=utf8mb4', 'DEFAULT CHARACTER SET = utf8', 'CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', "COMMENT='people (all)'", 'AUTO_INCREMENT = 100']) expect(forSqlite(`CREATE TABLE t (id INT DEFAULT (1)) ${options}`), options).toBe('CREATE TABLE t (id INT DEFAULT (1))');
    expect(forSqlite('CREATE TABLE t (id INT, UNIQUE KEY by_id (id))')).toBe('CREATE TABLE t (id INT, UNIQUE (id))');
    expect(forSqlite('CREATE TABLE t (id INT IDENTITY PRIMARY KEY)')).toMatch(/^CREATE TABLE t \(id INTEGER\s+PRIMARY KEY\)$/);
    expect(forSqlite('CREATE TABLE t (id SERIAL, serial TEXT, UNIQUE (serial))')).toBe('CREATE TABLE t (id INTEGER, serial TEXT, UNIQUE (serial))');
    expect(forSqlite('CREATE TABLE t (a NVARCHAR(MAX), b VARCHAR (max) NOT NULL)')).toBe('CREATE TABLE t (a NVARCHAR, b VARCHAR NOT NULL)');
    expect(forSqlite('CREATE TABLE t (id INT) WITHOUT ROWID')).toBe('CREATE TABLE t (id INT) WITHOUT ROWID');
  });
});

describe('MySQL from the best-known videos', () => {
  it('skips changes to a table that SQLite doesn’t have', () => {
    for (const change of ['MODIFY COLUMN email VARCHAR(100)', 'MODIFY email VARCHAR(100)\nAFTER last_name', 'ALTER price SET DEFAULT 0', 'AUTO_INCREMENT = 1000', 'ADD CONSTRAINT UNIQUE (name)', 'ADD CONSTRAINT chk CHECK (pay > 1)', 'ADD FOREIGN KEY(id)\nREFERENCES b(id)', 'ADD PRIMARY KEY (id)', 'DROP FOREIGN KEY a_1', 'DROP INDEX name_idx']) expect(forSqlite(`ALTER TABLE t\n${change}`), change).toBeUndefined();
    for (const change of ['ADD email VARCHAR(15)', 'ADD COLUMN modify INT', 'ADD unique_id INT', 'DROP COLUMN email', 'RENAME TO modify', 'RENAME COLUMN a TO b']) expect(forSqlite(`ALTER TABLE t ${change}`), change).toBe(`ALTER TABLE t ${change}`);
  });

  it('writes its short forms in full', () => {
    expect(forSqlite('ALTER TABLE t ADD last_name VARCHAR(50) NOT NULL AFTER first_name')).toBe('ALTER TABLE t ADD last_name VARCHAR(50) NOT NULL');
    expect(forSqlite('DROP INDEX i ON t')).toBe('DROP INDEX i');
    expect(forSqlite('CREATE TABLE o (id INT, FOREIGN KEY fk_id (id) REFERENCES t (id))')).toBe('CREATE TABLE o (id INT, FOREIGN KEY (id) REFERENCES t (id))');
    expect(forSqlite("INSERT INTO t VALUES (DEFAULT, 'default, (default,'), (default, 'b')")).toBe("INSERT INTO t VALUES (NULL, 'default, (default,'), (NULL, 'b')");
    expect(forSqlite('CREATE TRIGGER a AFTER INSERT ON t\nFOR EACH ROW\nUPDATE s SET n = n + 1')).toBe('CREATE TRIGGER a AFTER INSERT ON t\nFOR EACH ROW\nBEGIN UPDATE s SET n = n + 1; END');
    const whole = 'CREATE TRIGGER a AFTER INSERT ON t FOR EACH ROW BEGIN UPDATE s SET n = 1; END';
    expect(forSqlite(whole)).toBe(whole);
  });

  it('reads a very long INSERT quickly', () => {
    const start = Date.now();
    forSqlite(`INSERT INTO t VALUES ${"(DEFAULT, 'Ann', 5), ".repeat(3000)}(DEFAULT, 'Bob', 5)`);
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('running SQL', () => {
  it('finds nothing wrong in everyday scripts for other databases', async (t) => {
    if (!(await findToolchain(toolchainOf('sql')!, o))) return t.skip();
    const code = "CREATE TABLE dbo.t (id INT IDENTITY(1,1) PRIMARY KEY, n NVARCHAR(9) COMMENT 'it''s'); -- the user's\nGO\nSET AUTOCOMMIT = OFF;\nINSERT INTO t (n) VALUES (N'a'), (\"it's\");\nCOMMIT;\nSET AUTOCOMMIT = ON;\nSTART TRANSACTION;\nSTART TRANSACTION;\nDELETE FROM t WHERE n LIKE '%\\%' ESCAPE '\\';\nROLLBACK;\nSELECT * FROM t;";
    expect(await checkCode([{ path: 'main.sql', language: 'sql', lines: code.split('\n') }], o)).toMatchObject({ doubts: [], checked: ['sql'] });
  }, 30_000);

  it('never looks for a folder that the SQL names, not even while checking', async (t) => {
    if (!(await findToolchain(toolchainOf('sql')!, o))) return t.skip();
    const code = 'PRAGMA temp_store_directory = "C:/gone/x";\nPRAGMA "data_store_directory" = "C:/gone/x";'; // SQLite would say that it isn't there
    expect(await checkCode([{ path: 'main.sql', language: 'sql', lines: code.split('\n') }], o)).toMatchObject({ doubts: [], checked: ['sql'] });
  }, 30_000);

  it('shows % signs the way they are written', async (t) => {
    const chain = toolchainOf('sql')!;
    const found = await findToolchain(chain, o);
    if (!found) return t.skip();
    const folder = mkdtempSync(path.join(os.tmpdir(), 'sql-test-'));
    try {
      writeFileSync(path.join(folder, 'main.sql'), "SELECT '50%% %d %c' AS n;\nSELECT x%%2;");
      const job: Job = { ...found, files: [{ path: 'main.sql', language: 'sql', lines: [] }], folder, temp: folder, resources: RESOURCES };
      const { stdout } = await exec(job, chain.run(job)[0].args, { NO_COLOR: '1' });
      expect(stdout).toContain("> SELECT '50%% %d %c' AS n;");
      expect(stdout).toContain('│ 50%% %d %c │');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 30_000);
});
