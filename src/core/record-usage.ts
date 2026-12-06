/** Record one usage event as a charge (FR-03, D2, D5, D6, D7, D13). */
import { type ChargeRow, type Db, findChargeByEventId, findCurrentRate, insertCharge, type RateRow, withTransaction } from '../db/index.js';
import { DomainError } from './errors.js';
import { type AccountId, type EventId, type ExecutionId, type ModelName, toAccountId, toEventId, toExecutionId, toModelName } from './ids.js';
import { assertAmountWithinLimit, priceUsage, type UsagePrice } from './money.js';
import { balanceOf, type BalanceState } from './queries.js';
import { modelTokenCount, requireAccount } from './validate.js';

export interface RecordUsageInput {
  readonly accountId: string;
  readonly eventId: string;
  readonly executionId: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface RecordUsageResult extends BalanceState {
  readonly charge: ChargeRow;
  readonly price: UsagePrice;
  /** True when the event was already recorded with this identical payload; nothing new was recorded. */
  readonly replayed: boolean;
}

/** A usage event after validation. */
interface UsageEvent {
  readonly accountId: AccountId;
  readonly eventId: EventId;
  readonly executionId: ExecutionId;
  readonly model: ModelName;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

function usageEvent(input: RecordUsageInput): UsageEvent {
  return {
    accountId: toAccountId(input.accountId),
    eventId: toEventId(input.eventId),
    executionId: toExecutionId(input.executionId),
    model: toModelName(input.model),
    inputTokens: modelTokenCount(input.inputTokens, 'input_tokens'),
    outputTokens: modelTokenCount(input.outputTokens, 'output_tokens'),
  };
}

/** D7: the same event ID is a retry. An identical payload is a replay; anything else is a CONFLICT. */
function assertSamePayload(earlier: ChargeRow, event: UsageEvent): void {
  const identical =
    earlier.executionId === event.executionId &&
    earlier.rate.model === event.model &&
    earlier.inputTokens === event.inputTokens &&
    earlier.outputTokens === event.outputTokens;
  if (identical) return;
  throw new DomainError(
    'CONFLICT',
    `event_id "${event.eventId}" was already recorded on account "${event.accountId}" with a different payload ` +
      `(execution "${earlier.executionId}", model "${earlier.rate.model}", ` +
      `${earlier.inputTokens} input / ${earlier.outputTokens} output tokens). Nothing was recorded. ` +
      'A retry must send the identical payload; a new event needs a new event_id.',
  );
}

function requireRate(db: Db, model: ModelName): RateRow {
  const rate = findCurrentRate(db, model);
  if (rate !== null) return rate;
  throw new DomainError(
    'NO_RATE',
    `No rate is set for model "${model}", so the usage was not recorded. ` +
      'Ask the Platform Operator to set a rate for this model, then retry with the identical payload.',
  );
}

export function recordUsage(db: Db, input: RecordUsageInput): RecordUsageResult {
  const event = usageEvent(input);

  return withTransaction(db, 'write', () => {
    requireAccount(db, event.accountId);

    const earlier = findChargeByEventId(db, event.accountId, event.eventId);
    if (earlier !== null) {
      assertSamePayload(earlier, event);
      // D5: a replay keeps the rate it was first priced at.
      const price = priceUsage(earlier.inputTokens, earlier.outputTokens, earlier.rate);
      return { charge: earlier, price, replayed: true, ...balanceOf(db, event.accountId) };
    }

    const rate = requireRate(db, event.model);
    const price = priceUsage(event.inputTokens, event.outputTokens, rate);
    assertAmountWithinLimit(price.totalMicro, 'the charge for this event');
    // D2: usage is always recorded, even if it takes the balance below zero.
    const charge = insertCharge(db, {
      accountId: event.accountId,
      amountMicro: -price.totalMicro,
      eventId: event.eventId,
      executionId: event.executionId,
      rateId: rate.id,
      inputTokens: event.inputTokens,
      outputTokens: event.outputTokens,
    });
    return { charge, price, replayed: false, ...balanceOf(db, event.accountId) };
  });
}
