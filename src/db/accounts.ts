import { type Db, reader, writer } from './connection.js';
import { firstRow, textCol } from './rows.js';

export interface AccountRow {
  readonly id: string;
  /** When the account's first grant created it (UTC, ISO-8601). */
  readonly createdAt: string;
}

export function findAccount(db: Db, accountId: string): AccountRow | null {
  const row = firstRow(reader(db, 'SELECT id, created_at FROM accounts WHERE id = ?'), accountId);
  return row === null ? null : { id: textCol(row, 'id'), createdAt: textCol(row, 'created_at') };
}

/** Returns true when this call created the account. DO NOTHING never modifies an existing row. */
export function insertAccountIfMissing(db: Db, accountId: string): boolean {
  const result = writer(db, 'INSERT INTO accounts (id) VALUES (?) ON CONFLICT (id) DO NOTHING').run(accountId);
  return Number(result.changes) === 1;
}
