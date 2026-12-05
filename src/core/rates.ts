/** Set and list model rates (FR-02, D5, D15). Rates are versioned, never edited. */
import { type Db, findCurrentRate, insertRate, listCurrentRates, listRateHistory, type RateRow, withTransaction } from '../db/index.js';
import { toModelName } from './ids.js';
import { parsePricePer1k } from './money.js';

export interface SetRateInput {
  readonly model: string;
  /** Tokens per 1,000 input model tokens, > 0, at most 3 decimals. */
  readonly inputPricePer1k: string;
  /** Tokens per 1,000 output model tokens, > 0, at most 3 decimals. */
  readonly outputPricePer1k: string;
}

export interface SetRateResult {
  readonly rate: RateRow;
  readonly previous: RateRow | null;
  /** True when the model already had exactly this rate; no new version was recorded. */
  readonly unchanged: boolean;
}

export function setRate(db: Db, input: SetRateInput): SetRateResult {
  const model = toModelName(input.model);
  const inputMicroPer1k = parsePricePer1k(input.inputPricePer1k, 'input_price_per_1k');
  const outputMicroPer1k = parsePricePer1k(input.outputPricePer1k, 'output_price_per_1k');

  return withTransaction(db, 'write', () => {
    const current = findCurrentRate(db, model);
    if (current !== null && current.inputMicroPer1k === inputMicroPer1k && current.outputMicroPer1k === outputMicroPer1k) {
      return { rate: current, previous: current, unchanged: true };
    }
    // D5: existing charges keep the version they were priced at; only new usage uses this one.
    const rate = insertRate(db, { model, inputMicroPer1k, outputMicroPer1k });
    return { rate, previous: current, unchanged: false };
  });
}

export interface ListRatesInput {
  /** Given: every version for this model, oldest first. Omitted: the current rate of every model. */
  readonly model?: string | undefined;
}

export interface ListRatesResult {
  readonly rates: readonly RateRow[];
  readonly scope: 'current' | 'history';
}

export function listRates(db: Db, input: ListRatesInput): ListRatesResult {
  const model = input.model === undefined ? null : toModelName(input.model);
  return withTransaction(db, 'read', () =>
    model === null
      ? { rates: listCurrentRates(db), scope: 'current' }
      : { rates: listRateHistory(db, model), scope: 'history' },
  );
}
