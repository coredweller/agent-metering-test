/**
 * The SQLite connection: open, close, transactions, statement preparation.
 *
 * Append-only is enforced in code (PLAN.md D19), and this file is where that starts: it is the
 * only module that imports `node:sqlite` at runtime, and the connection never leaves src/db.
 * Callers outside src/db hold an opaque `Db` handle and can only call what src/db/index.ts
 * exports, which is SELECTs and plain INSERTs. At runtime, `reader`/`writer` refuse any other
 * statement, and where Node's SQLite has an authorizer (`setAuthorizer`, Node ≥ 24.10), SQLite
 * itself refuses anything but reads and inserts once the schema exists. test/append-only.test.ts
 * guards all of this.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { constants, DatabaseSync, type StatementSync } from 'node:sqlite';
import { logger } from '../logger.js';
import { SCHEMA } from './schema.js';

const BUSY_TIMEOUT_MS = 5000;

declare const dbBrand: unique symbol;
/** Opaque handle to an open ledger. It holds no methods and exposes no connection. */
export interface Db {
  readonly [dbBrand]: 'Db';
}

const connections = new WeakMap<Db, DatabaseSync>();
/** Handles currently inside withTransaction(db, 'write', ...). */
const writing = new WeakSet<Db>();

function connectionOf(db: Db): DatabaseSync {
  const connection = connections.get(db);
  if (connection === undefined) throw new Error('Database is closed or was not opened with openDb()');
  return connection;
}

/** The only SQLite actions the ledger needs once its schema exists: read, insert, transactions. */
const ALLOWED_ACTIONS: ReadonlySet<number> = new Set([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE,
  constants.SQLITE_TRANSACTION,
  constants.SQLITE_INSERT,
]);

/**
 * D19 at the SQLite level: deny UPDATE, DELETE, DROP, ALTER, CREATE (triggers included),
 * PRAGMA, ATTACH and every other action, and inserts into SQLite's own tables.
 */
export function appendOnlyAuthorizer(actionCode: number, arg1: string | null): number {
  if (!ALLOWED_ACTIONS.has(actionCode)) return constants.SQLITE_DENY;
  if (actionCode === constants.SQLITE_INSERT && arg1 !== null && arg1.toLowerCase().startsWith('sqlite_')) {
    return constants.SQLITE_DENY;
  }
  return constants.SQLITE_OK;
}

/** Opens (creating if needed) the ledger file and ensures the schema. ':memory:' gives a scratch DB. */
export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const connection = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    // Several stdio server processes (one per connected client) may share the file. The busy
    // timeout comes first, so a process that finds the file locked (switching to WAL takes a
    // lock) waits instead of failing; WAL then lets readers run beside the single writer.
    connection.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    connection.exec('PRAGMA journal_mode = WAL');
    connection.exec(SCHEMA);
    // Node < 24.10 has no authorizer; reader()/writer() still check every statement there.
    if (typeof connection.setAuthorizer === 'function') connection.setAuthorizer(appendOnlyAuthorizer);
  } catch (error) {
    logger.error('database open failed', { err: error, path });
    connection.close();
    throw error;
  }
  // An empty frozen object used only as a WeakMap key; this is the single place a Db is minted.
  const db = Object.freeze({}) as Db;
  connections.set(db, connection);
  logger.info('database opened', { path });
  return db;
}

/** Idempotent: closing an already-closed handle is a no-op and never throws. */
export function closeDb(db: Db): void {
  const connection = connections.get(db);
  if (connection === undefined) return;
  connections.delete(db);
  if (connection.isOpen) connection.close();
  logger.info('database closed');
}

/**
 * Runs `work` in one transaction. Writes take the write lock up front (`IMMEDIATE`) so a
 * check-then-insert (idempotency, account creation) cannot interleave with another process.
 * Anything thrown rolls everything back, so a rejected call records nothing.
 */
export function withTransaction<T>(db: Db, mode: 'read' | 'write', work: () => T): T {
  const connection = connectionOf(db);
  connection.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN');
  if (mode === 'write') writing.add(db);
  let committed = false;
  try {
    const value = work();
    connection.exec('COMMIT');
    committed = true;
    return value;
  } finally {
    writing.delete(db);
    if (!committed) rollback(connection);
  }
}

/** A failed ROLLBACK must not replace the error that caused it, so it is logged instead. */
function rollback(connection: DatabaseSync): void {
  try {
    connection.exec('ROLLBACK');
  } catch (error) {
    logger.error('rollback failed', { err: error });
  }
}

/** String literals hold data, not SQL, so they are blanked before the keyword checks. */
function sqlWithoutLiterals(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

const READ_STATEMENT = /^\s*(?:SELECT|WITH)\b/i;
const INSERT_STATEMENT = /^\s*INSERT\s+INTO\b/i;
/** Keywords no ledger statement needs: each changes, removes or restructures data. */
const FORBIDDEN_KEYWORD = /\b(?:UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|PRAGMA|ATTACH|DETACH|VACUUM|REINDEX|TRUNCATE)\b/i;
const CHAINED_STATEMENT = /;\s*\S/;

/** D19 in code: the statement must start the expected way and contain nothing that changes existing rows. */
function assertAppendOnly(sql: string, start: RegExp, expected: string): void {
  const code = sqlWithoutLiterals(sql);
  const keyword = FORBIDDEN_KEYWORD.exec(code)?.[0];
  if (!start.test(code) || keyword !== undefined || CHAINED_STATEMENT.test(code)) {
    const why = keyword === undefined ? `must be one ${expected} statement` : `must not use ${keyword.toUpperCase()}`;
    throw new Error(`Append-only ledger (D19): SQL ${why}: ${sql.trim().slice(0, 80)}`);
  }
}

function prepare(db: Db, sql: string): StatementSync {
  const statement = connectionOf(db).prepare(sql);
  statement.setReadBigInts(true);
  return statement;
}

/** A read statement (SELECT or WITH … SELECT). Integers come back as bigint, so amounts never pass through `number`. */
export function reader(db: Db, sql: string): StatementSync {
  assertAppendOnly(sql, READ_STATEMENT, 'SELECT');
  return prepare(db, sql);
}

/** A plain INSERT. Only allowed inside withTransaction(db, 'write', ...): an entry and its kind row are one unit. */
export function writer(db: Db, sql: string): StatementSync {
  if (!writing.has(db)) throw new Error('Ledger writes must run inside withTransaction(db, "write", ...)');
  assertAppendOnly(sql, INSERT_STATEMENT, 'INSERT INTO');
  return prepare(db, sql);
}
