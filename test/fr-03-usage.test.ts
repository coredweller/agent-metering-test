import { describe, expect, it } from 'vitest';
import { getBalance, grant, recordUsage, setRate } from '../src/core/index.js';
import { tableCounts } from '../src/db/index.js';
import { expectRejected, T, useFreshDb } from './helpers.js';
import { ACME, EVT_1, MODEL_A, seedAcmeAndRate } from './prd.js';

describe('FR-03 record usage (D2, D6, D7, D10, D13)', () => {
  const db = useFreshDb();

  it('PRD: evt-1 on run-17 (12,500 in / 3,000 out at 2/6) charges 25 + 18 = 43; balance 957', () => {
    seedAcmeAndRate(db());

    const result = recordUsage(db(), EVT_1);

    expect(result.replayed).toBe(false);
    expect(result.price).toEqual({ inputMicro: 25n * T, outputMicro: 18n * T, totalMicro: 43n * T });
    expect(result.charge).toMatchObject({
      kind: 'charge',
      seq: 2,
      amountMicro: -43n * T,
      eventId: 'evt-1',
      executionId: 'run-17',
      inputTokens: 12_500,
      outputTokens: 3_000,
      rate: { id: 1, model: MODEL_A },
    });
    expect(result.balanceMicro).toBe(957n * T);
  });

  it('an identical retry replays the original result and records nothing', () => {
    seedAcmeAndRate(db());
    const first = recordUsage(db(), EVT_1);
    const before = tableCounts(db());

    const retry = recordUsage(db(), { ...EVT_1, eventId: '  evt-1 ' });

    expect(retry.replayed).toBe(true);
    expect(retry.charge).toEqual(first.charge);
    expect(retry.balanceMicro).toBe(957n * T);
    expect(tableCounts(db())).toEqual(before);
  });

  it.each([
    ['execution ID', { executionId: 'run-18' }],
    ['model', { model: 'model-b' }],
    ['input tokens', { inputTokens: 12_501 }],
    ['output tokens', { outputTokens: 0 }],
  ])('the same event ID with a different %s is a CONFLICT and changes nothing', (_field, change) => {
    seedAcmeAndRate(db());
    setRate(db(), { model: 'model-b', inputPricePer1k: '1', outputPricePer1k: '1' });
    recordUsage(db(), EVT_1);

    const error = expectRejected(db(), 'CONFLICT', () => recordUsage(db(), { ...EVT_1, ...change }));

    expect(error.message).toContain('evt-1');
    expect(getBalance(db(), { accountId: ACME }).balanceMicro).toBe(957n * T);
  });

  it('D6: usage on a model with no rate is NO_RATE, records nothing, and succeeds once a rate is set', () => {
    grant(db(), { accountId: ACME, amount: '1000' });

    const error = expectRejected(db(), 'NO_RATE', () => recordUsage(db(), EVT_1));
    expect(error.message).toContain(MODEL_A);

    setRate(db(), { model: MODEL_A, inputPricePer1k: '2', outputPricePer1k: '6' });
    expect(recordUsage(db(), EVT_1).balanceMicro).toBe(957n * T);
  });

  it('D13: a 0/0 event is valid and charges 0', () => {
    seedAcmeAndRate(db());
    const result = recordUsage(db(), { ...EVT_1, inputTokens: 0, outputTokens: 0 });
    expect(result.price.totalMicro).toBe(0n);
    expect(result.charge.amountMicro).toBe(0n);
    expect(result.balanceMicro).toBe(1000n * T);
  });

  it.each([
    ['negative input', { inputTokens: -1 }],
    ['fractional output', { outputTokens: 1.5 }],
    ['NaN input', { inputTokens: Number.NaN }],
    ['infinite output', { outputTokens: Number.POSITIVE_INFINITY }],
    ['input above the per-event limit', { inputTokens: 1_000_000_000_001 }],
    ['blank event ID', { eventId: ' ' }],
    ['blank execution ID', { executionId: '' }],
    ['blank model', { model: '' }],
  ])('D13: rejects %s with INVALID_INPUT and records nothing', (_label, change) => {
    seedAcmeAndRate(db());
    expectRejected(db(), 'INVALID_INPUT', () => recordUsage(db(), { ...EVT_1, ...change }));
  });

  it('D2: usage beyond the balance is still recorded and the account shows as overdrawn', () => {
    seedAcmeAndRate(db());

    // 500,000 output tokens at 6 per 1k = 3,000 tokens, against a balance of 1,000.
    const result = recordUsage(db(), { ...EVT_1, inputTokens: 0, outputTokens: 500_000 });

    expect(result.balanceMicro).toBe(-2000n * T);
    expect(getBalance(db(), { accountId: ACME })).toMatchObject({ accountId: ACME, balanceMicro: -2000n * T, overdrawn: true });
  });

  it('D10: the same event ID on two accounts is two separate events', () => {
    seedAcmeAndRate(db());
    grant(db(), { accountId: 'globex', amount: '100' });

    recordUsage(db(), EVT_1);
    const other = recordUsage(db(), { ...EVT_1, accountId: 'globex' });

    expect(other.replayed).toBe(false);
    expect(other.balanceMicro).toBe(57n * T);
    expect(getBalance(db(), { accountId: ACME }).balanceMicro).toBe(957n * T);
  });

  it('rejects a charge larger than the per-entry limit with INVALID_INPUT', () => {
    grant(db(), { accountId: ACME, amount: '1000' });
    setRate(db(), { model: MODEL_A, inputPricePer1k: '1000', outputPricePer1k: '1000' });
    // 1e12 tokens at 1,000 per 1k = 1e12 tokens of charge, over the 1e9-token limit.
    expectRejected(db(), 'INVALID_INPUT', () =>
      recordUsage(db(), { ...EVT_1, inputTokens: 1_000_000_000_000, outputTokens: 0 }),
    );
  });
});
