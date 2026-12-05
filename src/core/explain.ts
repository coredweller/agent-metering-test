/**
 * Explain what an execution cost and why (FR-06, D14): every usage event behind it with its
 * model tokens and rate version, plus any corrections and their reasons.
 */
import {
  type ChargeRow,
  type CorrectionRow,
  type Db,
  listChargesForExecution,
  listCorrectionsOf,
  withTransaction,
} from '../db/index.js';
import { DomainError } from './errors.js';
import { type AccountId, type ExecutionId, toAccountId, toExecutionId } from './ids.js';
import { priceUsage, type UsagePrice } from './money.js';
import { requireAccount } from './validate.js';

export interface ExplainedCharge {
  readonly charge: ChargeRow;
  /** What the event cost when first recorded (always positive). */
  readonly price: UsagePrice;
  /** Corrections to this charge, oldest first; each one's targetMicro is the cost after it. */
  readonly corrections: readonly CorrectionRow[];
  /** Cost after all corrections (always ≥ 0). */
  readonly effectiveMicro: bigint;
}

export interface ExecutionExplanation {
  readonly accountId: AccountId;
  readonly executionId: ExecutionId;
  readonly charges: readonly ExplainedCharge[];
  /** Sum of the original charges. */
  readonly originalMicro: bigint;
  /** D14: what the execution costs now, after corrections. */
  readonly effectiveMicro: bigint;
}

export function explainExecution(db: Db, input: { readonly accountId: string; readonly executionId: string }): ExecutionExplanation {
  const accountId = toAccountId(input.accountId);
  const executionId = toExecutionId(input.executionId);

  return withTransaction(db, 'read', () => {
    requireAccount(db, accountId);
    const charges = listChargesForExecution(db, accountId, executionId);
    if (charges.length === 0) {
      throw new DomainError(
        'ENTRY_NOT_FOUND',
        `No usage has been recorded for execution "${executionId}" on account "${accountId}". Execution IDs are case-sensitive.`,
      );
    }
    const corrections = listCorrectionsOf(db, accountId, charges.map((charge) => charge.seq));

    const explained = charges.map((charge): ExplainedCharge => {
      const own = corrections.filter((correction) => correction.correctsSeq === charge.seq);
      const correctedMicro = own.reduce((sum, correction) => sum + correction.amountMicro, 0n);
      return {
        charge,
        price: priceUsage(charge.inputTokens, charge.outputTokens, charge.rate),
        corrections: own,
        // A charge is stored negative and its corrections carry signed balance effects.
        effectiveMicro: -(charge.amountMicro + correctedMicro),
      };
    });

    return {
      accountId,
      executionId,
      charges: explained,
      originalMicro: explained.reduce((sum, item) => sum + item.price.totalMicro, 0n),
      effectiveMicro: explained.reduce((sum, item) => sum + item.effectiveMicro, 0n),
    };
  });
}
