/**
 * Append-only guard (PLAN.md D19). There are no triggers, so these tests are what stop an
 * UPDATE, DELETE, REPLACE, upsert-update, DROP or trigger from creeping into the code.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { correct, getBalance, getStatement, grant, recordUsage, setRate } from '../src/core/index.js';
import { closeDb, openDb } from '../src/db/index.js';
import { expectEveryEntryHasOneKindRow, expectRejected, useFreshDb } from './helpers.js';
import { ACME, EVT_1, MODEL_A, seedAcmeAndRate } from './prd.js';

const SRC = join(import.meta.dirname, '..', 'src');

interface SourceFile {
  /** Repo-relative with forward slashes, e.g. "src/db/connection.ts". */
  readonly path: string;
  readonly text: string;
}

function sourceFiles(): SourceFile[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => ({
      path: `src/${file.split(sep).join('/')}`,
      text: readFileSync(join(SRC, file), 'utf8'),
    }));
}

/**
 * Statement shapes that change or remove existing rows. They match whole SQL forms, not bare
 * words, so `ON DELETE RESTRICT`, `string.replace()` and `map.delete()` are not flagged.
 */
const FORBIDDEN_SQL: ReadonlyArray<readonly [string, RegExp]> = [
  ['UPDATE … SET', /\bUPDATE\s+(?:OR\s+\w+\s+)?["`\w.]+\s+SET\b/i],
  ['DELETE FROM', /\bDELETE\s+FROM\b/i],
  ['REPLACE INTO / INSERT OR REPLACE', /\b(?:INSERT\s+OR\s+)?REPLACE\s+INTO\b/i],
  ['ON CONFLICT DO UPDATE', /\bDO\s+UPDATE\b/i],
  ['DROP', /\bDROP\s+(?:TABLE|INDEX|VIEW|TRIGGER)\b/i],
  ['ALTER TABLE', /\bALTER\s+TABLE\b/i],
  ['TRUNCATE', /\bTRUNCATE\s+TABLE\b/i],
  ['CREATE TRIGGER', /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i],
  ['cascading FK action', /\bON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|SET\s+(?:NULL|DEFAULT))\b/i],
];

function forbiddenSqlIn(text: string): string[] {
  return FORBIDDEN_SQL.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
}

const SQLITE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]node:sqlite['"]/;
const SQLITE_TYPE_ONLY_IMPORT = /^\s*import\s+type\s[^;]*from\s+['"]node:sqlite['"]/m;
const SQLITE_VALUE_IMPORT = /^\s*import\s+(?!type\s)[^;]*from\s+['"]node:sqlite['"]|import\s*\(\s*['"]node:sqlite['"]|require\s*\(\s*['"]node:sqlite['"]/m;

describe('D19 append-only guard: source', () => {
  it.each([
    ['UPDATE entries SET amount_micro = 0'],
    ['update OR IGNORE "grants" set reason = null'],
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

  it('no file in src/ contains SQL that updates, deletes, replaces, drops or adds a trigger', () => {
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
    const deepImport = /from\s+['"](?:\.\.?\/)+db\/(?!index\.js['"])[^'"]+['"]/;
    const offenders = sourceFiles()
      .filter((file) => !file.path.startsWith('src/db/') && deepImport.test(file.text))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });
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
