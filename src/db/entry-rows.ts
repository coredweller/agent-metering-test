/**
 * Ledger entry row types and the one SELECT that reads an entry with its kind row joined in.
 * Rows are a discriminated union on `kind`; a missing kind row is an integrity error.
 */
import { RATE_COLUMNS, type RateRow, toRateRow } from './rates.js';
import { bigintCol, intCol, optTextCol, type Row, textCol, value } from './rows.js';

interface EntryCommon {
  readonly seq: number;
  readonly accountId: string;
  /** Signed effect on the balance, in micro-tokens. */
  readonly amountMicro: bigint;
  readonly createdAt: string;
}

export interface GrantRow extends EntryCommon {
  readonly kind: 'grant';
  readonly reason: string | null;
  readonly idempotencyId: string | null;
}

/** A charge with its rate version joined in. The model is the rate's model (D18). */
export interface ChargeRow extends EntryCommon {
  readonly kind: 'charge';
  readonly eventId: string;
  readonly executionId: string;
  readonly rate: RateRow;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export type CorrectableKind = 'grant' | 'charge';

export interface CorrectionRow extends EntryCommon {
  readonly kind: 'correction';
  readonly correctsSeq: number;
  readonly correctsKind: CorrectableKind;
  readonly targetMicro: bigint;
  readonly reason: string;
  readonly idempotencyId: string | null;
}

export type EntryRow = GrantRow | ChargeRow | CorrectionRow;
export type EntryKind = EntryRow['kind'];

const RATE_SELECT = RATE_COLUMNS.split(', ')
  .map((column) => `r.${column} AS rate_${column}`)
  .join(', ');

/** Every entry with its kind row (and, for charges, its rate version) joined in. */
export const ENTRY_SELECT = `
SELECT e.seq, e.account_id, e.kind, e.amount_micro, e.created_at,
       g.seq AS grant_seq, g.reason AS grant_reason,
       c.seq AS charge_seq, c.event_id, c.execution_id, c.input_tokens, c.output_tokens, ${RATE_SELECT},
       k.seq AS correction_seq, k.corrects_seq, k.corrects_kind, k.target_micro, k.reason AS correction_reason,
       i.idempotency_id
FROM entries e
LEFT JOIN grants g           ON g.seq = e.seq
LEFT JOIN charges c          ON c.seq = e.seq
LEFT JOIN rates r            ON r.id = c.rate_id
LEFT JOIN corrections k      ON k.seq = e.seq
LEFT JOIN idempotency_keys i ON i.seq = e.seq`;

function correctableKind(raw: string): CorrectableKind {
  if (raw === 'grant' || raw === 'charge') return raw;
  throw new Error(`Unknown corrects_kind "${raw}"`);
}

function requireKindRow(row: Row, column: string, kind: EntryKind, seq: number): void {
  if (value(row, column) === null) throw new Error(`Ledger integrity: ${kind} entry ${seq} has no ${kind} row`);
}

/** The rate columns of an ENTRY_SELECT row, renamed back to a plain rates row. */
function joinedRate(row: Row): RateRow {
  const rateRow: Row = {};
  for (const column of RATE_COLUMNS.split(', ')) rateRow[column] = value(row, `rate_${column}`);
  return toRateRow(rateRow);
}

export function toEntryRow(row: Row): EntryRow {
  const common: EntryCommon = {
    seq: intCol(row, 'seq'),
    accountId: textCol(row, 'account_id'),
    amountMicro: bigintCol(row, 'amount_micro'),
    createdAt: textCol(row, 'created_at'),
  };
  const kind = textCol(row, 'kind');
  switch (kind) {
    case 'grant':
      requireKindRow(row, 'grant_seq', kind, common.seq);
      return { ...common, kind, reason: optTextCol(row, 'grant_reason'), idempotencyId: optTextCol(row, 'idempotency_id') };
    case 'charge':
      requireKindRow(row, 'charge_seq', kind, common.seq);
      return {
        ...common,
        kind,
        eventId: textCol(row, 'event_id'),
        executionId: textCol(row, 'execution_id'),
        rate: joinedRate(row),
        inputTokens: intCol(row, 'input_tokens'),
        outputTokens: intCol(row, 'output_tokens'),
      };
    case 'correction':
      requireKindRow(row, 'correction_seq', kind, common.seq);
      return {
        ...common,
        kind,
        correctsSeq: intCol(row, 'corrects_seq'),
        correctsKind: correctableKind(textCol(row, 'corrects_kind')),
        targetMicro: bigintCol(row, 'target_micro'),
        reason: textCol(row, 'correction_reason'),
        idempotencyId: optTextCol(row, 'idempotency_id'),
      };
    default:
      throw new Error(`Unknown entry kind "${kind}"`);
  }
}

/** Narrows an entry to the expected kind, or throws: used where a query can only yield one kind. */
export function expectKind<K extends EntryKind>(entry: EntryRow, kind: K): Extract<EntryRow, { kind: K }> {
  if (entry.kind !== kind) throw new Error(`Expected a ${kind} entry but entry ${entry.seq} is a ${entry.kind}`);
  // The check above proves the kind; TypeScript cannot narrow a union by a generic discriminant.
  return entry as Extract<EntryRow, { kind: K }>;
}
