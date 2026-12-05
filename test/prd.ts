/** The PRD scenario, verbatim: acme, model-a at 2/6, evt-1 on run-17 (12,500 in / 3,000 out). */
import { grant, recordUsage, type RecordUsageInput, setRate } from '../src/core/index.js';
import type { Db } from '../src/db/index.js';

export const ACME = 'acme';
export const MODEL_A = 'model-a';

export const EVT_1: RecordUsageInput = {
  accountId: ACME,
  eventId: 'evt-1',
  executionId: 'run-17',
  model: MODEL_A,
  inputTokens: 12_500,
  outputTokens: 3_000,
};

/** Grant 1,000 to acme (creating it) and price model-a at 2 in / 6 out per 1,000 model tokens. */
export function seedAcmeAndRate(db: Db): void {
  grant(db, { accountId: ACME, amount: '1000' });
  setRate(db, { model: MODEL_A, inputPricePer1k: '2', outputPricePer1k: '6' });
}

/** seedAcmeAndRate plus evt-1 → charge 43, balance 957. */
export function seedPrdScenario(db: Db): void {
  seedAcmeAndRate(db);
  recordUsage(db, EVT_1);
}
