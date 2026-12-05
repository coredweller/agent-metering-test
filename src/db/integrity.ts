/** Read-only integrity checks, used by tests and diagnostics. */
import { type Db, reader } from './connection.js';
import { intCol, requiredRow } from './rows.js';
import { TABLES, type TableName } from './schema.js';

/** Row count per table: tests compare before/after to prove a rejected call recorded nothing. */
export function tableCounts(db: Db): Record<TableName, number> {
  const counts = {} as Record<TableName, number>; // every key is filled by the loop below
  for (const table of TABLES) {
    counts[table] = intCol(requiredRow(reader(db, `SELECT COUNT(*) AS total FROM ${table}`), `COUNT(${table})`), 'total');
  }
  return counts;
}

/**
 * Entries without their kind row. SQLite cannot declare "every entry has exactly one kind row",
 * so the inserts guarantee it inside one transaction and this check proves it (should be 0).
 */
export function countEntriesWithoutKindRow(db: Db): number {
  const row = requiredRow(
    reader(
      db,
      `SELECT COUNT(*) AS total FROM entries e
       WHERE (e.kind = 'grant'      AND NOT EXISTS (SELECT 1 FROM grants      WHERE seq = e.seq))
          OR (e.kind = 'charge'     AND NOT EXISTS (SELECT 1 FROM charges     WHERE seq = e.seq))
          OR (e.kind = 'correction' AND NOT EXISTS (SELECT 1 FROM corrections WHERE seq = e.seq))`,
    ),
    'integrity check',
  );
  return intCol(row, 'total');
}
