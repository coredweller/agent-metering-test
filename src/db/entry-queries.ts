/** Read-only queries over the ledger. All are scoped to one account (D10). */
import { type Db, reader } from './connection.js';
import { type ChargeRow, type CorrectionRow, ENTRY_SELECT, type EntryRow, expectKind, type GrantRow, toEntryRow } from './entry-rows.js';
import { bigintCol, firstRow, intCol, requiredRow } from './rows.js';

/** Another account's entry is simply not found. */
export function findEntry(db: Db, accountId: string, seq: number): EntryRow | null {
  const row = firstRow(reader(db, `${ENTRY_SELECT} WHERE e.account_id = ? AND e.seq = ?`), accountId, seq);
  return row === null ? null : toEntryRow(row);
}

export function findChargeByEventId(db: Db, accountId: string, eventId: string): ChargeRow | null {
  const row = firstRow(reader(db, `${ENTRY_SELECT} WHERE c.account_id = ? AND c.event_id = ?`), accountId, eventId);
  return row === null ? null : expectKind(toEntryRow(row), 'charge');
}

export function findEntryByIdempotencyId(db: Db, accountId: string, idempotencyId: string): GrantRow | CorrectionRow | null {
  const row = firstRow(
    reader(db, `${ENTRY_SELECT} WHERE i.account_id = ? AND i.idempotency_id = ?`),
    accountId,
    idempotencyId,
  );
  if (row === null) return null;
  const entry = toEntryRow(row);
  if (entry.kind === 'charge') throw new Error(`Idempotency id ${idempotencyId} resolved to charge ${entry.seq}`);
  return entry;
}

/** Balance (D12): never stored, always the sum of the account's entries. */
export function sumAccount(db: Db, accountId: string): bigint {
  const row = requiredRow(
    reader(db, 'SELECT COALESCE(SUM(amount_micro), 0) AS total FROM entries WHERE account_id = ?'),
    'SUM(entries)',
    accountId,
  );
  return bigintCol(row, 'total');
}

/** Sum of the signed amounts of every correction to one original entry. */
export function sumCorrections(db: Db, accountId: string, originalSeq: number): bigint {
  const row = requiredRow(
    reader(
      db,
      `SELECT COALESCE(SUM(e.amount_micro), 0) AS total
       FROM corrections k JOIN entries e ON e.seq = k.seq
       WHERE k.account_id = ? AND k.corrects_seq = ?`,
    ),
    'SUM(corrections)',
    accountId,
    originalSeq,
  );
  return bigintCol(row, 'total');
}

export function countEntries(db: Db, accountId: string): number {
  const row = requiredRow(reader(db, 'SELECT COUNT(*) AS total FROM entries WHERE account_id = ?'), 'COUNT(entries)', accountId);
  return intCol(row, 'total');
}

export type StatementRow = EntryRow & {
  /** Balance immediately after this entry. */
  readonly runningMicro: bigint;
};

/** One page of the statement in recording order (D17), with the running balance per line. */
export function listStatement(db: Db, accountId: string, limit: number, offset: number): StatementRow[] {
  // The window runs over all of the account's entries before LIMIT/OFFSET pick the page, so
  // running balances are right on every page.
  return reader(
    db,
    `WITH page AS (
       SELECT seq, SUM(amount_micro) OVER (ORDER BY seq ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_micro
       FROM entries WHERE account_id = ? ORDER BY seq LIMIT ? OFFSET ?
     )
     SELECT q.*, page.running_micro FROM (${ENTRY_SELECT}) q JOIN page ON page.seq = q.seq ORDER BY q.seq`,
  )
    .all(accountId, limit, offset)
    .map((row) => ({ ...toEntryRow(row), runningMicro: bigintCol(row, 'running_micro') }));
}

/** One page of an execution's charges, in recording order. */
export function listChargesForExecution(db: Db, accountId: string, executionId: string, limit: number, offset: number): ChargeRow[] {
  return reader(db, `${ENTRY_SELECT} WHERE c.account_id = ? AND c.execution_id = ? ORDER BY e.seq LIMIT ? OFFSET ?`)
    .all(accountId, executionId, limit, offset)
    .map((row) => expectKind(toEntryRow(row), 'charge'));
}

export interface ExecutionTotals {
  /** Charges in the execution. */
  readonly charges: number;
  /** Signed sum of the charges as recorded (≤ 0). */
  readonly chargesMicro: bigint;
  /** Signed sum of every correction to those charges. */
  readonly correctionsMicro: bigint;
}

/** Aggregates over all of an execution's charges, so totals are right whichever page is shown. */
export function sumExecution(db: Db, accountId: string, executionId: string): ExecutionTotals {
  const row = requiredRow(
    reader(
      db,
      `SELECT
         (SELECT COUNT(*) FROM charges c
           WHERE c.account_id = ?1 AND c.execution_id = ?2) AS charges,
         (SELECT COALESCE(SUM(e.amount_micro), 0) FROM charges c JOIN entries e ON e.seq = c.seq
           WHERE c.account_id = ?1 AND c.execution_id = ?2) AS charges_micro,
         (SELECT COALESCE(SUM(e.amount_micro), 0) FROM corrections k
           JOIN entries e ON e.seq = k.seq
           JOIN charges c ON c.seq = k.corrects_seq
           WHERE k.account_id = ?1 AND c.account_id = ?1 AND c.execution_id = ?2) AS corrections_micro`,
    ),
    'SUM(execution)',
    accountId,
    executionId,
  );
  return {
    charges: intCol(row, 'charges'),
    chargesMicro: bigintCol(row, 'charges_micro'),
    correctionsMicro: bigintCol(row, 'corrections_micro'),
  };
}

/** Corrections of the given originals. Callers pass one page of seqs (≤ PAGE.maxLimit), so the IN list stays small. */
export function listCorrectionsOf(db: Db, accountId: string, originalSeqs: readonly number[]): CorrectionRow[] {
  if (originalSeqs.length === 0) return [];
  const placeholders = originalSeqs.map(() => '?').join(', ');
  return reader(db, `${ENTRY_SELECT} WHERE k.account_id = ? AND k.corrects_seq IN (${placeholders}) ORDER BY e.seq`)
    .all(accountId, ...originalSeqs)
    .map((row) => expectKind(toEntryRow(row), 'correction'));
}
