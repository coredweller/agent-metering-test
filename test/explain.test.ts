import { describe, expect, it } from 'vitest';
import { correct, explainExecution, recordUsage } from '../src/core/index.js';
import { expectRejected, T, useFreshDb } from './helpers.js';
import { ACME, EVT_1, MODEL_A, seedPrdScenario } from './prd.js';

describe('explainExecution (Owner: "why did our balance drop after run-17?", D14)', () => {
  const db = useFreshDb();

  it('PRD: run-17 cost 43, from evt-1 on model-a (12,500 in at 2, 3,000 out at 6)', () => {
    seedPrdScenario(db());

    const explained = explainExecution(db(), { accountId: ACME, executionId: 'run-17' });

    expect(explained).toMatchObject({ accountId: ACME, executionId: 'run-17', originalMicro: 43n * T, effectiveMicro: 43n * T });
    expect(explained.charges).toHaveLength(1);
    expect(explained.charges[0]).toMatchObject({
      charge: {
        eventId: 'evt-1',
        inputTokens: 12_500,
        outputTokens: 3_000,
        rate: { id: 1, model: MODEL_A, inputMicroPer1k: 2n * T, outputMicroPer1k: 6n * T },
      },
      price: { inputMicro: 25n * T, outputMicro: 18n * T, totalMicro: 43n * T },
      corrections: [],
      effectiveMicro: 43n * T,
    });
  });

  it('shows corrections with their reasons, and the effective cost after them', () => {
    seedPrdScenario(db());
    correct(db(), { accountId: ACME, eventId: 'evt-1', targetAmount: '40', reason: 'wrong rate applied' });

    const explained = explainExecution(db(), { accountId: ACME, executionId: 'run-17' });

    expect(explained.originalMicro).toBe(43n * T);
    expect(explained.effectiveMicro).toBe(40n * T);
    expect(explained.charges[0]?.corrections.map((c) => [c.amountMicro, c.targetMicro, c.reason])).toEqual([
      [3n * T, 40n * T, 'wrong rate applied'],
    ]);
  });

  it('adds up every event in the execution, and only that execution', () => {
    seedPrdScenario(db());
    recordUsage(db(), { ...EVT_1, eventId: 'evt-2', inputTokens: 1_000, outputTokens: 1_000 }); // 2 + 6 = 8
    recordUsage(db(), { ...EVT_1, eventId: 'evt-3', executionId: 'run-18' });
    correct(db(), { accountId: ACME, eventId: 'evt-2', targetAmount: '0', reason: 'test traffic' });

    const explained = explainExecution(db(), { accountId: ACME, executionId: 'run-17' });

    expect(explained.charges.map((item) => [item.charge.eventId, item.effectiveMicro])).toEqual([
      ['evt-1', 43n * T],
      ['evt-2', 0n],
    ]);
    expect(explained.originalMicro).toBe(51n * T);
    expect(explained.effectiveMicro).toBe(43n * T);
  });

  it('pages the events, while the costs and corrections cover the whole execution', () => {
    seedPrdScenario(db());
    recordUsage(db(), { ...EVT_1, eventId: 'evt-2', inputTokens: 1_000, outputTokens: 1_000 }); // 8
    recordUsage(db(), { ...EVT_1, eventId: 'evt-3', inputTokens: 500, outputTokens: 500 }); // 1 + 3 = 4
    correct(db(), { accountId: ACME, eventId: 'evt-3', targetAmount: '1', reason: 'partial refund' });

    const first = explainExecution(db(), { accountId: ACME, executionId: 'run-17', limit: 2 });
    expect(first.charges.map((item) => item.charge.eventId)).toEqual(['evt-1', 'evt-2']);
    expect(first).toMatchObject({ total: 3, limit: 2, offset: 0, hasMore: true, nextOffset: 2 });
    expect(first.originalMicro).toBe(55n * T);
    expect(first.effectiveMicro).toBe(52n * T);

    const second = explainExecution(db(), { accountId: ACME, executionId: 'run-17', limit: 2, offset: 2 });
    expect(second).toMatchObject({ total: 3, hasMore: false, nextOffset: null, originalMicro: 55n * T, effectiveMicro: 52n * T });
    expect(second.charges.map((item) => [item.charge.eventId, item.effectiveMicro, item.corrections.length])).toEqual([
      ['evt-3', 1n * T, 1],
    ]);

    const past = explainExecution(db(), { accountId: ACME, executionId: 'run-17', offset: 10 });
    expect(past).toMatchObject({ charges: [], total: 3, hasMore: false, nextOffset: null, effectiveMicro: 52n * T });
  });

  it('says plainly when the execution does not exist (ENTRY_NOT_FOUND)', () => {
    seedPrdScenario(db());
    const error = expectRejected(db(), 'ENTRY_NOT_FOUND', () =>
      explainExecution(db(), { accountId: ACME, executionId: 'run-99' }),
    );
    expect(error.message).toContain('"run-99"');
  });

  it('execution IDs are case-sensitive', () => {
    seedPrdScenario(db());
    expectRejected(db(), 'ENTRY_NOT_FOUND', () => explainExecution(db(), { accountId: ACME, executionId: 'RUN-17' }));
  });
});
