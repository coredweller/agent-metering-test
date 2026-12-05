/**
 * Correct a grant or charge to a target amount (FR-05, D8, D11). The ledger records the
 * difference from the current effective amount; corrections always point at the original.
 */
import {
  type ChargeRow,
  type CorrectionRow,
  type Db,
  type EntryRow,
  findChargeByEventId,
  findEntry,
  findEntryByIdempotencyId,
  type GrantRow,
  insertCorrection,
  sumAccount,
  sumCorrections,
  withTransaction,
} from '../db/index.js';
import { DomainError, invalidInput } from './errors.js';
import { type AccountId, toAccountId, toEventId, toOptionalIdempotencyId } from './ids.js';
import { assertAmountWithinLimit, formatTokens, parseAmount } from './money.js';
import { requireAccount, requiredText, wholeNumberInRange } from './validate.js';

export interface CorrectInput {
  readonly accountId: string;
  /** The original entry, by its statement seq. Give exactly one of entrySeq and eventId. */
  readonly entrySeq?: number | undefined;
  /** The original charge, by its usage event ID. */
  readonly eventId?: string | undefined;
  /** What the original entry should amount to from now on, in tokens, ≥ 0. 0 voids it. */
  readonly targetAmount: string;
  readonly reason: string;
  readonly idempotencyId?: string | undefined;
}

export interface CorrectResult {
  readonly correction: CorrectionRow;
  readonly original: GrantRow | ChargeRow;
  /** The original's effective amount (as a positive size) before and after this correction. */
  readonly effectiveBeforeMicro: bigint;
  readonly effectiveAfterMicro: bigint;
  /** True when this call repeated an earlier one with the same idempotency ID; nothing new was recorded. */
  readonly replayed: boolean;
  readonly balanceMicro: bigint;
}

type OriginalRef = { readonly by: 'seq'; readonly seq: number } | { readonly by: 'event'; readonly eventId: string };

function originalRef(input: CorrectInput): OriginalRef {
  if (input.entrySeq !== undefined && input.eventId !== undefined) {
    throw invalidInput('Give either entry_seq or event_id to identify the entry to correct, not both');
  }
  if (input.entrySeq !== undefined) {
    return { by: 'seq', seq: wholeNumberInRange(input.entrySeq, 'entry_seq', 1, Number.MAX_SAFE_INTEGER) };
  }
  if (input.eventId !== undefined) return { by: 'event', eventId: toEventId(input.eventId) };
  throw invalidInput('Give entry_seq (from the statement) or event_id (for a charge) to identify the entry to correct');
}

function findOriginal(db: Db, accountId: AccountId, ref: OriginalRef): EntryRow {
  const entry = ref.by === 'seq' ? findEntry(db, accountId, ref.seq) : findChargeByEventId(db, accountId, ref.eventId);
  if (entry === null) {
    const what = ref.by === 'seq' ? `entry ${ref.seq}` : `charge for event_id "${ref.eventId}"`;
    throw new DomainError(
      'ENTRY_NOT_FOUND',
      `There is no ${what} on account "${accountId}". Read the statement to find the entry's seq.`,
    );
  }
  return entry;
}

/** Grants add to the balance and charges take from it: +1 or -1 turns a size into a balance effect. */
function balanceSign(original: GrantRow | ChargeRow): bigint {
  return original.kind === 'grant' ? 1n : -1n;
}

function result(
  db: Db,
  accountId: AccountId,
  original: GrantRow | ChargeRow,
  correction: CorrectionRow,
  replayed: boolean,
): CorrectResult {
  return {
    correction,
    original,
    // The difference moved the original from its previous effective size to the target.
    effectiveBeforeMicro: correction.targetMicro - balanceSign(original) * correction.amountMicro,
    effectiveAfterMicro: correction.targetMicro,
    replayed,
    balanceMicro: sumAccount(db, accountId),
  };
}

export function correct(db: Db, input: CorrectInput): CorrectResult {
  const accountId = toAccountId(input.accountId);
  const ref = originalRef(input);
  const targetMicro = parseAmount(input.targetAmount, 'target_amount');
  if (targetMicro < 0n) {
    throw invalidInput(`target_amount must be 0 or more (got "${input.targetAmount}"); use 0 to void the entry`);
  }
  const reason = requiredText(input.reason, 'reason');
  const idempotencyId = toOptionalIdempotencyId(input.idempotencyId);

  return withTransaction(db, 'write', () => {
    requireAccount(db, accountId);
    const original = findOriginal(db, accountId, ref);
    if (original.kind === 'correction') {
      throw new DomainError(
        'CANNOT_CORRECT_CORRECTION',
        `Entry ${original.seq} is itself a correction (of entry ${original.correctsSeq}). ` +
          `Correct the original entry ${original.correctsSeq} instead, giving its new target amount.`,
      );
    }

    if (idempotencyId !== null) {
      const earlier = findEntryByIdempotencyId(db, accountId, idempotencyId);
      if (earlier !== null) {
        const identical =
          earlier.kind === 'correction' &&
          earlier.correctsSeq === original.seq &&
          earlier.targetMicro === targetMicro &&
          earlier.reason === reason;
        if (!identical) {
          throw new DomainError(
            'CONFLICT',
            `idempotency_id "${idempotencyId}" was already used on account "${accountId}" for a different request ` +
              `(entry ${earlier.seq}, a ${earlier.kind}). Nothing was recorded. Use a new idempotency_id for a new request.`,
          );
        }
        return result(db, accountId, original, earlier, true);
      }
    }

    const sign = balanceSign(original);
    const effectiveMicro = original.amountMicro + sumCorrections(db, accountId, original.seq);
    const differenceMicro = sign * targetMicro - effectiveMicro;
    assertAmountWithinLimit(differenceMicro, `the change from ${formatTokens(sign * effectiveMicro)} to the target`);
    const correction = insertCorrection(db, {
      accountId,
      amountMicro: differenceMicro,
      correctsSeq: original.seq,
      correctsKind: original.kind,
      targetMicro,
      reason,
      idempotencyId,
    });
    return result(db, accountId, original, correction, false);
  });
}
