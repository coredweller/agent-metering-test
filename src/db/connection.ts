/**
 * The SQLite connection: open, close, transactions, statement preparation.
 *
 * Append-only is enforced in code (PLAN.md D19), and this file is where that starts: it is the
 * only module that imports `node:sqlite` at runtime, and the connection never leaves src/db.
 * Callers outside src/db hold an opaque `Db` handle and can only call what src/db/index.ts
 * exports, which is SELECTs and plain INSERTs. test/append-only.test.ts guards all of this.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { logger } from '../logger.js';
import { SCHEMA } from './schema.js';

const BUSY_TIMEOUT_MS = 5000;

declare const dbBrand: unique symbol;
/** Opaque handle to an open ledger. It holds no methods and exposes no connection. */
export interface Db {
  readonly [dbBrand]: 'Db';
}

const connections = new WeakMap<Db, DatabaseSync>();

function connectionOf(db: Db): DatabaseSync {
  const connection = connections.get(db);
  if (connection === undefined) throw new Error('Database is closed or was not opened with openDb()');
  return connection;
}

/** Opens (creating if needed) the ledger file and ensures the schema. ':memory:' gives a scratch DB. */
export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const connection = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  // Several stdio server processes (one per connected client) may share the file: WAL lets
  // readers run beside the single writer, and the busy timeout makes writers queue.
  connection.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  connection.exec(SCHEMA);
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
  let committed = false;
  try {
    const value = work();
    connection.exec('COMMIT');
    committed = true;
    return value;
  } finally {
    if (!committed) connection.exec('ROLLBACK');
  }
}

/** A read statement. Integers come back as bigint, so amounts never pass through `number`. */
export function reader(db: Db, sql: string): StatementSync {
  const statement = connectionOf(db).prepare(sql);
  statement.setReadBigInts(true);
  return statement;
}

/** A write statement. Only allowed inside withTransaction(db, 'write', ...): an entry and its kind row are one unit. */
export function writer(db: Db, sql: string): StatementSync {
  if (!connectionOf(db).isTransaction) throw new Error('Ledger writes must run inside withTransaction()');
  return reader(db, sql);
}
