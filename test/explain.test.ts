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
