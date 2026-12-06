/**
 * Append-only guard (PLAN.md D19). There are no triggers, so these tests are what stop an
 * UPDATE, DELETE, REPLACE, upsert-update, DROP or trigger from creeping into the code.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { constants, DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { correct, getBalance, getStatement, grant, recordUsage, setRate } from '../src/core/index.js';
import { appendOnlyAuthorizer, reader, withTransaction, writer } from '../src/db/connection.js';
import * as dbPublic from '../src/db/index.js';
import { closeDb, openDb } from '../src/db/index.js';
import { expectEveryEntryHasOneKindRow, expectRejected, useFreshDb } from './helpers.js';
import { ACME, EVT_1, MODEL_A, seedAcmeAndRate } from './prd.js';

const ROOT = join(import.meta.dirname, '..');
/** Every directory whose code can reach the ledger: the server and the scripts. */
const SCANNED_DIRS = ['src', 'scripts'] as const;

interface SourceFile {
  /** Repo-relative with forward slashes, e.g. "src/db/connection.ts". */
  readonly path: string;
  readonly text: string;
}

function filesIn(dir: string): SourceFile[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.[cm]?[jt]s$/.test(file))
    .map((file) => ({
      path: `${dir}/${file.split(sep).join('/')}`,
      text: readFileSync(join(ROOT, dir, file), 'utf8'),
    }));
}

function sourceFiles(): SourceFile[] {
  return SCANNED_DIRS.flatMap(filesIn);
}

/** An identifier, quoted identifier, or a template-literal placeholder standing in for one. */
const IDENT = String.raw`(?:["\`\w.]+|\$\{[^}]*\})`;

/**
 * Statement shapes that change or remove existing rows. They match whole SQL forms, not bare
 * words, so `ON DELETE RESTRICT`, `string.replace()` and `map.delete()` are not flagged.
 * Block comments are removed before matching, so `UPDATE/**\/entries SET` is still seen.
 */
const FORBIDDEN_SQL: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'UPDATE … SET',
    new RegExp(
      String.raw`\bUPDATE\s+(?:OR\s+\w+\s+)?${IDENT}(?:\s+(?:AS\s+)?(?!SET\b)\w+)?(?:\s+INDEXED\s+BY\s+\w+|\s+NOT\s+INDEXED)?\s+SET\b`,
      'i',
    ),
  ],
  ['DELETE FROM', /\bDELETE\s+FROM\b/i],
  ['REPLACE INTO / INSERT OR REPLACE', /\b(?:INSERT\s+OR\s+)?REPLACE\s+INTO\b/i],
  ['ON CONFLICT DO UPDATE', /\bDO\s+UPDATE\b/i],
  ['DROP', /\bDROP\s+(?:TABLE|INDEX|VIEW|TRIGGER)\b/i],
  ['ALTER TABLE', /\bALTER\s+TABLE\b/i],
  ['TRUNCATE', /\bTRUNCATE\s+TABLE\b/i],
  ['CREATE TRIGGER', /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i],
  ['cascading FK action', /\bON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|SET\s+(?:NULL|DEFAULT))\b/i],
  ['PRAGMA writable_schema', /\bwritable_schema\b/i],
];

function forbiddenSqlIn(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return FORBIDDEN_SQL.filter(([, pattern]) => pattern.test(code)).map(([label]) => label);
}

const SQLITE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]node:sqlite['"]/;
const SQLITE_TYPE_ONLY_IMPORT = /^\s*import\s+type\s[^;]*from\s+['"]node:sqlite['"]/m;
const SQLITE_VALUE_IMPORT = /^\s*import\s+(?!type\s)[^;]*from\s+['"]node:sqlite['"]|import\s*\(\s*['"]node:sqlite['"]|require\s*\(\s*['"]node:sqlite['"]/m;

describe('D19 append-only guard: source', () => {
  it.each([
    ['UPDATE entries SET amount_micro = 0'],
    ['update OR IGNORE "grants" set reason = null'],
    ['UPDATE entries AS e SET amount_micro = 0'],
    ['UPDATE entries e SET amount_micro = 0'],
    ['UPDATE entries INDEXED BY entries_account_seq SET amount_micro = 0'],
    ['UPDATE/**/entries/**/SET amount_micro = 0'],
    ['`UPDATE ${table} SET amount_micro = 0`'],
    ['PRAGMA writable_schema = ON'],
    ['DELETE FROM charges WHERE seq = 1'],
    ['INSERT OR REPLACE INTO rates (id) VALUES (1)'],
    ['REPLACE INTO rates (id) VALUES (1)'],
    ['INSERT INTO accounts (id) VALUES (?) ON CONFLICT (id) DO UPDATE SET id = excluded.id'],
    ['DROP TABLE entries'],
    ['ALTER TABLE entries ADD COLUMN x'],
    ['CREATE TEMP TRIGGER t BEFORE DELETE ON entries BEGIN SELECT 1; END'],
    ['REFERENCES entries (seq) ON DELETE CASCADE'],
  ])('the patterns catch %s (so a broken pattern cannot pass silently)', (sql) => {
    expect(forbiddenSqlIn(sql)).not.toEqual([]);
  });

  it.each([
    ['INSERT INTO accounts (id) VALUES (?) ON CONFLICT (id) DO NOTHING'],
    ['REFERENCES accounts (id) ON DELETE RESTRICT'],
    [`text.replace(/0+$/, '')`],
    ['connections.delete(db)'],
    ['nothing here updates or deletes'],
  ])('the patterns allow %s', (text) => {
    expect(forbiddenSqlIn(text)).toEqual([]);
  });

  it('no file in src/ or scripts/ contains SQL that updates, deletes, replaces, drops or adds a trigger', () => {
    const offenders = sourceFiles()
      .map((file) => ({ path: file.path, found: forbiddenSqlIn(file.text) }))
      .filter((file) => file.found.length > 0);
    expect(offenders).toEqual([]);
  });

  it('only src/db/ imports node:sqlite, and only src/db/connection.ts at runtime', () => {
    const files = sourceFiles();
    const anyImport = files.filter((file) => SQLITE_IMPORT.test(file.text)).map((file) => file.path);
    const valueImport = files.filter((file) => SQLITE_VALUE_IMPORT.test(file.text)).map((file) => file.path);

    expect(anyImport.filter((path) => !path.startsWith('src/db/'))).toEqual([]);
    expect(valueImport).toEqual(['src/db/connection.ts']);
    // Sanity: the regexes see the real imports, so an empty result above is meaningful.
    expect(files.some((file) => SQLITE_TYPE_ONLY_IMPORT.test(file.text))).toBe(true);
  });

  it('code outside src/db reaches the database only through src/db/index.ts', () => {
    const deepImport = /(?:from\s+|import\s*\(\s*)['"](?:\.\.?\/)+(?:src\/)?db\/(?!index\.js['"])[^'"]+['"]/;
    const offenders = sourceFiles()
      .filter((file) => !file.path.startsWith('src/db/') && deepImport.test(file.text))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it('src/db/index.ts does not export a way to run arbitrary SQL', () => {
    expect(Object.keys(dbPublic)).not.toEqual(expect.arrayContaining(['reader']));
    expect(Object.keys(dbPublic)).not.toEqual(expect.arrayContaining(['writer']));
    expect(Object.keys(dbPublic)).not.toEqual(expect.arrayContaining(['appendOnlyAuthorizer']));
    expect(Object.keys(dbPublic).filter((name) => /^(?:connection|prepare|exec|raw|run)/i.test(name))).toEqual([]);
  });
});

describe('D19 append-only guard: runtime statement checks', () => {
  const db = useFreshDb();

  const read = (sql: string): unknown => withTransaction(db(), 'read', () => reader(db(), sql).all());
  const write = (sql: string): unknown => withTransaction(db(), 'write', () => writer(db(), sql));

  it.each([
    ['UPDATE entries SET amount_micro = 0'],
    ['DELETE FROM entries'],
    ['WITH doomed AS (SELECT seq FROM entries) DELETE FROM entries WHERE seq IN doomed'],
    ['INSERT INTO accounts (id) VALUES (1)'],
    ['SELECT 1; DELETE FROM entries'],
    ['PRAGMA writable_schema = ON'],
    ['CREATE TEMP TRIGGER t AFTER INSERT ON entries BEGIN SELECT 1; END'],
  ])('reader() refuses %s', (sql) => {
    expect(() => read(sql)).toThrow(/Append-only ledger \(D19\)/);
  });

  it.each([
    ['UPDATE entries SET amount_micro = 0'],
    ['INSERT OR REPLACE INTO accounts (id) VALUES (?)'],
    ['REPLACE INTO accounts (id) VALUES (?)'],
    ['INSERT INTO accounts (id) VALUES (?) ON CONFLICT (id) DO UPDATE SET id = excluded.id'],
    ['SELECT * FROM entries'],
    ["INSERT INTO accounts (id) VALUES ('a'); DELETE FROM entries"],
  ])('writer() refuses %s', (sql) => {
    expect(() => write(sql)).toThrow(/Append-only ledger \(D19\)/);
  });

  it('a keyword inside a string literal is data, not SQL', () => {
    expect(read("SELECT 'update or delete me' AS note")).toEqual([{ note: 'update or delete me' }]);
  });

  it('writer() refuses to run outside a write transaction, including inside a read transaction', () => {
    const sql = 'INSERT INTO accounts (id) VALUES (?)';
    expect(() => writer(db(), sql)).toThrow(/withTransaction/);
    expect(() => withTransaction(db(), 'read', () => writer(db(), sql))).toThrow(/withTransaction/);
  });
});

describe('D19 append-only guard: SQLite authorizer', () => {
  it.each([
    ['UPDATE', constants.SQLITE_UPDATE, 'entries'],
    ['DELETE', constants.SQLITE_DELETE, 'entries'],
    ['DROP TABLE', constants.SQLITE_DROP_TABLE, 'entries'],
    ['ALTER TABLE', constants.SQLITE_ALTER_TABLE, 'main'],
    ['CREATE TRIGGER', constants.SQLITE_CREATE_TRIGGER, 't'],
    ['CREATE TEMP TRIGGER', constants.SQLITE_CREATE_TEMP_TRIGGER, 't'],
    ['CREATE TABLE', constants.SQLITE_CREATE_TABLE, 'x'],
    ['PRAGMA', constants.SQLITE_PRAGMA, 'writable_schema'],
    ['ATTACH', constants.SQLITE_ATTACH, 'other.db'],
    ['INSERT into a SQLite table', constants.SQLITE_INSERT, 'sqlite_master'],
  ])('denies %s', (_label, action, arg1) => {
    expect(appendOnlyAuthorizer(action, arg1)).toBe(constants.SQLITE_DENY);
  });

  it.each([
    ['SELECT', constants.SQLITE_SELECT, null],
    ['READ', constants.SQLITE_READ, 'entries'],
    ['FUNCTION', constants.SQLITE_FUNCTION, null],
    ['TRANSACTION', constants.SQLITE_TRANSACTION, 'BEGIN'],
    ['INSERT into a ledger table', constants.SQLITE_INSERT, 'entries'],
  ])('allows %s', (_label, action, arg1) => {
    expect(appendOnlyAuthorizer(action, arg1)).toBe(constants.SQLITE_OK);
  });

  it.skipIf(typeof DatabaseSync.prototype.setAuthorizer !== 'function')(
    'is installed on an open ledger: a statement that passes the text checks is still refused by SQLite',
    () => {
      const db = openDb(':memory:');
      try {
        // A table-valued pragma has no PRAGMA keyword for the text check to see; the authorizer denies it.
        expect(() => withTransaction(db, 'read', () => reader(db, "SELECT name FROM pragma_table_info('entries')").all())).toThrow(
          /not authorized/,
        );
      } finally {
        closeDb(db);
      }
    },
  );
});

describe('D19 append-only guard: database', () => {
  it('the created schema has no triggers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'metering-guard-'));
    const path = join(dir, 'ledger.db');
    try {
      closeDb(openDb(path));
      const inspect = new DatabaseSync(path, { readOnly: true });
      try {
        const triggers = inspect.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`).all();
        expect(triggers).toEqual([]);
      } finally {
        inspect.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('D18/D19 every entry has exactly one kind row after each operation', () => {
  const db = useFreshDb();

  it('holds through grants, usage, retries, corrections, rejections and reads', () => {
    const steps: ReadonlyArray<readonly [string, () => unknown]> = [
      ['seed (grant creates account + rate)', () => seedAcmeAndRate(db())],
      ['grant with idempotency id', () => grant(db(), { accountId: ACME, amount: '50', idempotencyId: 'g-1' })],
      ['grant retry', () => grant(db(), { accountId: ACME, amount: '50', idempotencyId: 'g-1' })],
      ['new rate version', () => setRate(db(), { model: MODEL_A, inputPricePer1k: '3', outputPricePer1k: '7' })],
      ['usage', () => recordUsage(db(), EVT_1)],
      ['usage retry', () => recordUsage(db(), EVT_1)],
      ['correct charge', () => correct(db(), { accountId: ACME, eventId: 'evt-1', targetAmount: '40', reason: 'wrong rate applied' })],
      ['correct grant to 0', () => correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '0', reason: 'void' })],
      ['reads', () => [getBalance(db(), { accountId: ACME }), getStatement(db(), { accountId: ACME })]],
      [
        'rejected: usage conflict',
        () => expectRejected(db(), 'CONFLICT', () => recordUsage(db(), { ...EVT_1, inputTokens: 1 })),
      ],
      [
        'rejected: correcting a correction',
        () =>
          expectRejected(db(), 'CANNOT_CORRECT_CORRECTION', () =>
            correct(db(), { accountId: ACME, entrySeq: 4, targetAmount: '1', reason: 'x' }),
          ),
      ],
    ];

    for (const [, run] of steps) {
      run();
      expectEveryEntryHasOneKindRow(db());
    }
  });
});
