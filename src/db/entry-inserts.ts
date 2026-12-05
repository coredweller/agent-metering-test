/**
 * The only way entries get into the ledger. Each function writes the shared `entries` row, its
 * kind row and (when given) its idempotency key, then reads the entry back. Plain INSERTs only:
 * nothing here, or anywhere, updates or deletes (D19). Must run inside withTransaction(db, 'write').
 */
import { type Db, writer } from './connection.js';
import { findEntry } from './entry-queries.js';
import { type ChargeRow, type CorrectableKind, type CorrectionRow, type EntryKind, type EntryRow, expectKind, type GrantRow } from './entry-rows.js';
import { intCol, requiredRow } from './rows.js';

function insertEntryRow(db: Db, accountId: string, kind: EntryKind, amountMicro: bigint): number {
  const row = requiredRow(
    writer(db, 'INSERT INTO entries (account_id, kind, amount_micro) VALUES (?, ?, ?) RETURNING seq'),
    'INSERT INTO entries',
    accountId,
    kind,
    amountMicro,
  );
  return intCol(row, 'seq');
}

function insertIdempotencyKey(db: Db, accountId: string, idempotencyId: string | null, seq: number, kind: 'grant' | 'correction'): void {
  if (idempotencyId === null) return;
  writer(db, 'INSERT INTO idempotency_keys (account_id, idempotency_id, seq, kind) VALUES (?, ?, ?, ?)').run(
    accountId,
    idempotencyId,
    seq,
    kind,
  );
}

function readBack(db: Db, accountId: string, seq: number): EntryRow {
  const entry = findEntry(db, accountId, seq);
  if (entry === null) throw new Error(`Entry ${seq} was not found right after it was inserted`);
  return entry;
}

export interface NewGrant {
  readonly accountId: string;
  readonly amountMicro: bigint;
  readonly reason: string | null;
  readonly idempotencyId: string | null;
}

export function insertGrant(db: Db, grant: NewGrant): GrantRow {
  const seq = insertEntryRow(db, grant.accountId, 'grant', grant.amountMicro);
  writer(db, 'INSERT INTO grants (seq, account_id, reason) VALUES (?, ?, ?)').run(seq, grant.accountId, grant.reason);
  insertIdempotencyKey(db, grant.accountId, grant.idempotencyId, seq, 'grant');
  return expectKind(readBack(db, grant.accountId, seq), 'grant');
}

export interface NewCharge {
  readonly accountId: string;
  readonly amountMicro: bigint;
  readonly eventId: string;
  readonly executionId: string;
  readonly rateId: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export function insertCharge(db: Db, charge: NewCharge): ChargeRow {
  const seq = insertEntryRow(db, charge.accountId, 'charge', charge.amountMicro);
  writer(
    db,
    `INSERT INTO charges (seq, account_id, event_id, execution_id, rate_id, input_tokens, output_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(seq, charge.accountId, charge.eventId, charge.executionId, charge.rateId, charge.inputTokens, charge.outputTokens);
  return expectKind(readBack(db, charge.accountId, seq), 'charge');
}

export interface NewCorrection {
  readonly accountId: string;
  readonly amountMicro: bigint;
  readonly correctsSeq: number;
  readonly correctsKind: CorrectableKind;
  readonly targetMicro: bigint;
  readonly reason: string;
  readonly idempotencyId: string | null;
}

export function insertCorrection(db: Db, correction: NewCorrection): CorrectionRow {
  const seq = insertEntryRow(db, correction.accountId, 'correction', correction.amountMicro);
  writer(
    db,
    `INSERT INTO corrections (seq, account_id, corrects_seq, corrects_kind, target_micro, reason)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(seq, correction.accountId, correction.correctsSeq, correction.correctsKind, correction.targetMicro, correction.reason);
  insertIdempotencyKey(db, correction.accountId, correction.idempotencyId, seq, 'correction');
  return expectKind(readBack(db, correction.accountId, seq), 'correction');
}
