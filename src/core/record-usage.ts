/** Record one usage event as a charge (FR-03, D2, D5, D6, D7, D13). */
import { type ChargeRow, type Db, findChargeByEventId, findCurrentRate, insertCharge, sumAccount, withTransaction } from '../db/index.js';
import { DomainError } from './errors.js';
import { toAccountId, toEventId, toExecutionId, toModelName } from './ids.js';
import { assertAmountWithinLimit, priceUsage, type UsagePrice } from './money.js';
import { modelTokenCount, requireAccount } from './validate.js';

export interface RecordUsageInput {
  readonly accountId: string;
  readonly eventId: string;
  readonly executionId: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface RecordUsageResult {
  readonly charge: ChargeRow;
  readonly price: UsagePrice;
  /** True when the event was already recorded with this identical payload; nothing new was recorded. */
  readonly replayed: boolean;
  readonly balanceMicro: bigint;
}

export function recordUsage(db: Db, input: RecordUsageInput): RecordUsageResult {
  const accountId = toAccountId(input.accountId);
  const eventId = toEventId(input.eventId);
  const executionId = toExecutionId(input.executionId);
  const model = toModelName(input.model);
  const inputTokens = modelTokenCount(input.inputTokens, 'input_tokens');
  const outputTokens = modelTokenCount(input.outputTokens, 'output_tokens');

  return withTransaction(db, 'write', () => {
    requireAccount(db, accountId);

    // D7: the same event ID is a retry. Identical payload → replay; anything else → conflict.
    const earlier = findChargeByEventId(db, accountId, eventId);
    if (earlier !== null) {
      const identical =
        earlier.executionId === executionId &&
        earlier.rate.model === model &&
        earlier.inputTokens === inputTokens &&
        earlier.outputTokens === outputTokens;
      if (!identical) {
        throw new DomainError(
          'CONFLICT',
          `event_id "${eventId}" was already recorded on account "${accountId}" with a different payload ` +
            `(execution "${earlier.executionId}", model "${earlier.rate.model}", ` +
            `${earlier.inputTokens} input / ${earlier.outputTokens} output tokens). Nothing was recorded. ` +
            'A retry must send the identical payload; a new event needs a new event_id.',
        );
      }
      // D5: a replay keeps the rate it was first priced at.
      return {
        charge: earlier,
        price: priceUsage(earlier.inputTokens, earlier.outputTokens, earlier.rate),
        replayed: true,
        balanceMicro: sumAccount(db, accountId),
      };
    }

    const rate = findCurrentRate(db, model);
    if (rate === null) {
      throw new DomainError(
        'NO_RATE',
        `No rate is set for model "${model}", so the usage was not recorded. ` +
          'Ask the Platform Operator to set a rate for this model, then retry with the identical payload.',
      );
    }
    const price = priceUsage(inputTokens, outputTokens, rate);
    assertAmountWithinLimit(price.totalMicro, 'the charge for this event');
    // D2: usage is always recorded, even if it takes the balance below zero.
    const charge = insertCharge(db, {
      accountId,
      amountMicro: -price.totalMicro,
      eventId,
      executionId,
      rateId: rate.id,
      inputTokens,
      outputTokens,
    });
    return { charge, price, replayed: false, balanceMicro: sumAccount(db, accountId) };
  });
}
