import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect } from 'vitest';
import { DomainError, type DomainErrorCode } from '../src/core/index.js';
import { closeDb, countEntriesWithoutKindRow, type Db, openDb, tableCounts } from '../src/db/index.js';

/** One token in micro-tokens: `957n * T` reads as "957 tokens". */
export const T = 1_000_000n;

/** A fresh temp-file database per test (same WAL/file path as production, unlike ':memory:'). */
export function useFreshDb(): () => Db {
  let dir: string | null = null;
  let db: Db | null = null;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'metering-test-'));
    db = openDb(join(dir, 'ledger.db'));
  });
  afterEach(() => {
    if (db !== null) closeDb(db);
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
    db = null;
    dir = null;
  });
  return () => {
    if (db === null) throw new Error('useFreshDb(): the database is only available inside a test');
    return db;
  };
}

/**
 * D18/D19: every `entries` row has exactly one kind row. None is missing (integrity query), and
 * there are no extras: each kind table keys on seq and its FK pins the entry's kind, so a seq
 * can sit in only one of them, and the kind rows add up to the entries.
 */
export function expectEveryEntryHasOneKindRow(db: Db): void {
  expect(countEntriesWithoutKindRow(db)).toBe(0);
  const counts = tableCounts(db);
  expect(counts.grants + counts.charges + counts.corrections).toBe(counts.entries);
}

/**
 * Asserts `run` throws a DomainError with `code` AND that no table gained a row: every
 * rejection path must record nothing. Returns the error so tests can check its message.
 */
export function expectRejected(db: Db, code: DomainErrorCode, run: () => unknown): DomainError {
  const before = tableCounts(db);
  let thrown: unknown = null;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DomainError);
  if (!(thrown instanceof DomainError)) throw new Error('expected a DomainError (asserted above)');
  expect(thrown.code).toBe(code);
  expect(tableCounts(db)).toEqual(before);
  return thrown;
}
