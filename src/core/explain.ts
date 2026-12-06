/**
 * Explain what an execution cost and why (FR-06, D14): every usage event behind it with its
 * model tokens and rate version, plus any corrections and their reasons. The events are paged;
 * the totals always cover the whole execution.
 */
import {
  type ChargeRow,
  type CorrectionRow,
  type Db,
  listChargesForExecution,
  listCorrectionsOf,
  sumExecution,
  withTransaction,
} from '../db/index.js';
import { DomainError } from './errors.js';
import { type AccountId, type ExecutionId, toAccountId, toExecutionId } from './ids.js';
import { priceUsage, type UsagePrice } from './money.js';
import { type PageInfo, pageInfo, pageRequest } from './paging.js';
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

export interface ExecutionExplanation extends PageInfo {
  readonly accountId: AccountId;
  readonly executionId: ExecutionId;
  /** This page of the execution's charges, oldest first. `total` counts them all. */
  readonly charges: readonly ExplainedCharge[];
  /** Sum of all the execution's charges as first recorded. */
  readonly originalMicro: bigint;
  /** D14: what the whole execution costs now, after corrections. */
  readonly effectiveMicro: bigint;
}

export interface ExplainInput {
  readonly accountId: string;
  readonly executionId: string;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

function explainCharge(charge: ChargeRow, corrections: readonly CorrectionRow[]): ExplainedCharge {
  const own = corrections.filter((correction) => correction.correctsSeq === charge.seq);
  const correctedMicro = own.reduce((sum, correction) => sum + correction.amountMicro, 0n);
  return {
    charge,
    price: priceUsage(charge.inputTokens, charge.outputTokens, charge.rate),
    corrections: own,
    // A charge is stored negative and its corrections carry signed balance effects.
    effectiveMicro: -(charge.amountMicro + correctedMicro),
  };
}

export function explainExecution(db: Db, input: ExplainInput): ExecutionExplanation {
  const accountId = toAccountId(input.accountId);
  const executionId = toExecutionId(input.executionId);
  const page = pageRequest(input);

  return withTransaction(db, 'read', () => {
    requireAccount(db, accountId);
    const totals = sumExecution(db, accountId, executionId);
    if (totals.charges === 0) {
      throw new DomainError(
        'ENTRY_NOT_FOUND',
        `No usage has been recorded for execution "${executionId}" on account "${accountId}". Execution IDs are case-sensitive.`,
      );
    }
    const charges = listChargesForExecution(db, accountId, executionId, page.limit, page.offset);
    const corrections = listCorrectionsOf(db, accountId, charges.map((charge) => charge.seq));

    return {
      accountId,
      executionId,
      charges: charges.map((charge) => explainCharge(charge, corrections)),
      originalMicro: -totals.chargesMicro,
      effectiveMicro: -(totals.chargesMicro + totals.correctionsMicro),
      ...pageInfo(page, charges.length, totals.charges),
    };
  });
}
