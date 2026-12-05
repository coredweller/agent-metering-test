import { type Db, reader, writer } from './connection.js';
import { firstRow } from './rows.js';

export function accountExists(db: Db, accountId: string): boolean {
  return firstRow(reader(db, 'SELECT 1 AS found FROM accounts WHERE id = ?'), accountId) !== null;
}

/** Returns true when this call created the account. DO NOTHING never modifies an existing row. */
export function insertAccountIfMissing(db: Db, accountId: string): boolean {
  const result = writer(db, 'INSERT INTO accounts (id) VALUES (?) ON CONFLICT (id) DO NOTHING').run(accountId);
  return Number(result.changes) === 1;
}
