import { describe, expect, it } from 'vitest';
import { explainExecution, listRates, recordUsage, setRate } from '../src/core/index.js';
import { tableCounts } from '../src/db/index.js';
import { expectRejected, T, useFreshDb } from './helpers.js';
import { ACME, EVT_1, MODEL_A, seedAcmeAndRate } from './prd.js';

describe('FR-02 set and change rates (D5, D15)', () => {
  const db = useFreshDb();

  it('PRD: sets model-a to 2 input / 6 output tokens per 1,000 model tokens', () => {
    const result = setRate(db(), { model: MODEL_A, inputPricePer1k: '2', outputPricePer1k: '6' });

    expect(result.unchanged).toBe(false);
    expect(result.previous).toBeNull();
    expect(result.rate).toMatchObject({ id: 1, model: MODEL_A, inputMicroPer1k: 2n * T, outputMicroPer1k: 6n * T });
    expect(listRates(db(), {})).toEqual({ scope: 'current', rates: [result.rate] });
  });

  it('changing a rate adds a new version and keeps the old one', () => {
    const first = setRate(db(), { model: MODEL_A, inputPricePer1k: '2', outputPricePer1k: '6' });
    const second = setRate(db(), { model: MODEL_A, inputPricePer1k: '3', outputPricePer1k: '7' });

    expect(second.previous).toEqual(first.rate);
    expect(second.rate.id).toBe(2);
    expect(listRates(db(), {}).rates).toEqual([second.rate]);
    expect(listRates(db(), { model: MODEL_A })).toEqual({ scope: 'history', rates: [first.rate, second.rate] });
  });

  it('D5: existing charges keep the rate they were first priced at; new usage gets the new rate', () => {
    seedAcmeAndRate(db());
    recordUsage(db(), EVT_1);
    setRate(db(), { model: MODEL_A, inputPricePer1k: '4', outputPricePer1k: '12' });
    recordUsage(db(), { ...EVT_1, eventId: 'evt-2' });

    const replayOfOld = recordUsage(db(), EVT_1);
    expect(replayOfOld.replayed).toBe(true);
    expect(replayOfOld.price.totalMicro).toBe(43n * T);

    const explained = explainExecution(db(), { accountId: ACME, executionId: 'run-17' });
    expect(explained.charges.map((item) => [item.charge.eventId, item.charge.rate.id, item.price.totalMicro])).toEqual([
      ['evt-1', 1, 43n * T],
      ['evt-2', 2, 86n * T],
    ]);
  });

  it('setting the current rate again records nothing new', () => {
    setRate(db(), { model: MODEL_A, inputPricePer1k: '2', outputPricePer1k: '6' });
    const before = tableCounts(db());

    const again = setRate(db(), { model: MODEL_A, inputPricePer1k: '2.000', outputPricePer1k: '6' });

    expect(again.unchanged).toBe(true);
    expect(tableCounts(db())).toEqual(before);
  });

  it('accepts prices with up to 3 decimals and charges them exactly', () => {
    seedAcmeAndRate(db());
    setRate(db(), { model: 'model-b', inputPricePer1k: '0.125', outputPricePer1k: '0.001' });
    const usage = recordUsage(db(), { ...EVT_1, eventId: 'evt-b', model: 'model-b', inputTokens: 1_000, outputTokens: 1 });
    expect(usage.price).toEqual({ inputMicro: 125_000n, outputMicro: 1n, totalMicro: 125_001n });
  });

  it.each([
    ['input price 0', { inputPricePer1k: '0' }],
    ['negative output price', { outputPricePer1k: '-6' }],
    ['4 decimals', { inputPricePer1k: '0.0005' }],
    ['not a number', { outputPricePer1k: 'six' }],
    ['above the maximum', { inputPricePer1k: '1000.001' }],
    ['blank model', { model: '  ' }],
  ])('rejects %s with INVALID_INPUT and records nothing', (_label, change) => {
    expectRejected(db(), 'INVALID_INPUT', () =>
      setRate(db(), { model: MODEL_A, inputPricePer1k: '2', outputPricePer1k: '6', ...change }),
    );
  });

  it('lists nothing (genuinely empty) before any rate is set', () => {
    expect(listRates(db(), {})).toEqual({ scope: 'current', rates: [] });
    expect(listRates(db(), { model: 'model-z' })).toEqual({ scope: 'history', rates: [] });
  });
});
