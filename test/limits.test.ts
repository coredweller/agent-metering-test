/**
 * Every limit, from both sides: the exact maximum is accepted and one step past it is rejected
 * with INVALID_INPUT, recording nothing. An off-by-one (`>` vs `>=`) fails one of the two rows.
 */
import { describe, expect, it } from 'vitest';
import {
  correct,
  explainExecution,
  getBalance,
  getStatement,
  grant,
  listRates,
  PAGE,
  recordUsage,
  setRate,
} from '../src/core/index.js';
import { expectRejected, T, useFreshDb } from './helpers.js';
import { ACME, EVT_1, MODEL_A, seedPrdScenario } from './prd.js';

const MAX_ID = 'x'.repeat(128);
const MAX_TEXT = 'r'.repeat(500);

describe('limits: exact maximum accepted, maximum + 1 rejected', () => {
  const db = useFreshDb();

  describe('grant amount (1,000,000,000 tokens per entry)', () => {
    it('accepts exactly 1,000,000,000', () => {
      expect(grant(db(), { accountId: ACME, amount: '1000000000' }).balanceMicro).toBe(1_000_000_000n * T);
    });

    it.each(['1000000000.000001', '1000000001'])('rejects %s', (amount) => {
      expectRejected(db(), 'INVALID_INPUT', () => grant(db(), { accountId: ACME, amount }));
    });

    it('accepts the smallest amount, 0.000001', () => {
      expect(grant(db(), { accountId: ACME, amount: '0.000001' }).balanceMicro).toBe(1n);
    });
  });

  describe('IDs (128 characters)', () => {
    it('accepts a 128-character account ID and event ID', () => {
      grant(db(), { accountId: MAX_ID, amount: '100' });
      setRate(db(), { model: MODEL_A, inputPricePer1k: '2', outputPricePer1k: '6' });
      const usage = recordUsage(db(), { ...EVT_1, accountId: MAX_ID, eventId: MAX_ID, executionId: MAX_ID });
      expect(usage.charge.eventId).toBe(MAX_ID);
    });

    it.each([
      ['account_id', () => grant(db(), { accountId: `${MAX_ID}x`, amount: '1' })],
      ['event_id', () => recordUsage(db(), { ...EVT_1, eventId: `${MAX_ID}x` })],
      ['execution_id', () => recordUsage(db(), { ...EVT_1, executionId: `${MAX_ID}x` })],
      ['model', () => setRate(db(), { model: `${MAX_ID}x`, inputPricePer1k: '1', outputPricePer1k: '1' })],
      ['idempotency_id', () => grant(db(), { accountId: ACME, amount: '1', idempotencyId: `${MAX_ID}x` })],
    ])('rejects a 129-character %s', (_field, run) => {
      seedPrdScenario(db());
      expectRejected(db(), 'INVALID_INPUT', run);
    });
  });

  describe('reasons (500 characters)', () => {
    it('accepts a 500-character grant reason and correction reason', () => {
      grant(db(), { accountId: ACME, amount: '10', reason: MAX_TEXT });
      const fix = correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '5', reason: MAX_TEXT });
      expect(fix.correction.reason).toBe(MAX_TEXT);
    });

    it.each([
      ['grant', () => grant(db(), { accountId: ACME, amount: '10', reason: `${MAX_TEXT}r` })],
      ['correct', () => correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '5', reason: `${MAX_TEXT}r` })],
    ])('rejects a 501-character %s reason', (_operation, run) => {
      grant(db(), { accountId: ACME, amount: '10' });
      expectRejected(db(), 'INVALID_INPUT', run);
    });

    it('rejects a blank correction reason', () => {
      grant(db(), { accountId: ACME, amount: '10' });
      expectRejected(db(), 'INVALID_INPUT', () => correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '5', reason: '   ' }));
    });
  });

  describe('a charge (1,000,000,000 tokens per entry)', () => {
    // At the maximum price of 1,000 per 1,000 model tokens, one model token costs one token.
    const priceAtMax = () => setRate(db(), { model: 'model-max', inputPricePer1k: '1000', outputPricePer1k: '1000' });

    it('accepts a charge of exactly 1,000,000,000', () => {
      grant(db(), { accountId: ACME, amount: '1' });
      priceAtMax();
      const usage = recordUsage(db(), { ...EVT_1, model: 'model-max', inputTokens: 1_000_000_000, outputTokens: 0 });
      expect(usage.price.totalMicro).toBe(1_000_000_000n * T);
      expect(usage.overdrawn).toBe(true);
    });

    it('rejects a charge one token over', () => {
      grant(db(), { accountId: ACME, amount: '1' });
      priceAtMax();
      expectRejected(db(), 'INVALID_INPUT', () =>
        recordUsage(db(), { ...EVT_1, model: 'model-max', inputTokens: 1_000_000_000, outputTokens: 1 }),
      );
    });
  });

  describe('model tokens (1,000,000,000,000 per side)', () => {
    const cheapest = () => setRate(db(), { model: 'model-min', inputPricePer1k: '0.001', outputPricePer1k: '0.001' });

    it('accepts exactly 1,000,000,000,000 model tokens', () => {
      grant(db(), { accountId: ACME, amount: '1' });
      cheapest();
      const usage = recordUsage(db(), { ...EVT_1, model: 'model-min', inputTokens: 1_000_000_000_000, outputTokens: 0 });
      expect(usage.price.totalMicro).toBe(1_000_000n * T);
    });

    it.each([
      ['input_tokens', { inputTokens: 1_000_000_000_001 }],
      ['output_tokens', { outputTokens: 1_000_000_000_001 }],
    ])('rejects one more %s', (_field, tokens) => {
      grant(db(), { accountId: ACME, amount: '1' });
      cheapest();
      expectRejected(db(), 'INVALID_INPUT', () => recordUsage(db(), { ...EVT_1, model: 'model-min', ...tokens }));
    });
  });

  describe('prices (0.001 to 1,000 per 1,000 model tokens)', () => {
    it.each([['0.001'], ['1000']])('accepts %s', (price) => {
      expect(setRate(db(), { model: MODEL_A, inputPricePer1k: price, outputPricePer1k: price }).rate.model).toBe(MODEL_A);
    });

    it.each([['0.0001'], ['1000.001'], ['0']])('rejects %s', (price) => {
      expectRejected(db(), 'INVALID_INPUT', () => setRate(db(), { model: MODEL_A, inputPricePer1k: price, outputPricePer1k: '1' }));
    });
  });

  describe('correction target (0 to 1,000,000,000 tokens)', () => {
    it.each([['0'], ['1000000000']])('accepts %s', (targetAmount) => {
      grant(db(), { accountId: ACME, amount: '1000' });
      const fix = correct(db(), { accountId: ACME, entrySeq: 1, targetAmount, reason: 'boundary' });
      expect(fix.effectiveAfterMicro).toBe(BigInt(targetAmount) * T);
    });

    it.each([['1000000000.000001'], ['-0.000001']])('rejects %s', (targetAmount) => {
      grant(db(), { accountId: ACME, amount: '1000' });
      expectRejected(db(), 'INVALID_INPUT', () => correct(db(), { accountId: ACME, entrySeq: 1, targetAmount, reason: 'boundary' }));
    });
  });

  describe(`pages (1 to ${PAGE.maxLimit} per page)`, () => {
    it.each([[1], [PAGE.maxLimit]])('accepts limit %i', (limit) => {
      seedPrdScenario(db());
      expect(getStatement(db(), { accountId: ACME, limit }).limit).toBe(limit);
      expect(explainExecution(db(), { accountId: ACME, executionId: 'run-17', limit }).limit).toBe(limit);
    });

    it.each([
      ['statement limit 0', () => getStatement(db(), { accountId: ACME, limit: 0 })],
      ['statement limit max + 1', () => getStatement(db(), { accountId: ACME, limit: PAGE.maxLimit + 1 })],
      ['statement offset -1', () => getStatement(db(), { accountId: ACME, offset: -1 })],
      ['explain limit 0', () => explainExecution(db(), { accountId: ACME, executionId: 'run-17', limit: 0 })],
      ['explain limit max + 1', () => explainExecution(db(), { accountId: ACME, executionId: 'run-17', limit: PAGE.maxLimit + 1 })],
      ['explain offset 1.5', () => explainExecution(db(), { accountId: ACME, executionId: 'run-17', offset: 1.5 })],
    ])('rejects %s', (_label, run) => {
      seedPrdScenario(db());
      expectRejected(db(), 'INVALID_INPUT', run);
    });
  });

  describe('blank IDs are rejected by every operation', () => {
    it.each([
      ['getBalance', () => getBalance(db(), { accountId: '' })],
      ['getStatement', () => getStatement(db(), { accountId: '   ' })],
      ['explainExecution account_id', () => explainExecution(db(), { accountId: '', executionId: 'run-17' })],
      ['explainExecution execution_id', () => explainExecution(db(), { accountId: ACME, executionId: '  ' })],
      ['listRates model', () => listRates(db(), { model: ' ' })],
      ['recordUsage event_id', () => recordUsage(db(), { ...EVT_1, eventId: '' })],
      ['correct event_id', () => correct(db(), { accountId: ACME, eventId: ' ', targetAmount: '1', reason: 'x' })],
    ])('%s', (_label, run) => {
      seedPrdScenario(db());
      expectRejected(db(), 'INVALID_INPUT', run);
    });
  });
});
