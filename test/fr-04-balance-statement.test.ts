import { describe, expect, it } from 'vitest';
import { correct, getBalance, getStatement, grant, recordUsage } from '../src/core/index.js';
import { expectRejected, T, useFreshDb } from './helpers.js';
import { ACME, EVT_1, seedPrdScenario } from './prd.js';

describe('FR-04 balance and statement (D2, D12, D17)', () => {
  const db = useFreshDb();

  it('PRD: after evt-1 the balance is 957', () => {
    seedPrdScenario(db());
    expect(getBalance(db(), { accountId: ACME })).toMatchObject({ accountId: ACME, balanceMicro: 957n * T, overdrawn: false });
  });

  it('balance and statement carry when the account was created (UTC, ISO-8601), unchanged by later entries', () => {
    const before = new Date().toISOString();
    seedPrdScenario(db());
    const created = getBalance(db(), { accountId: ACME }).accountCreatedAt;

    expect(created).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // Same clock source format, so string order is time order; allow 1s of clock skew.
    expect(created >= new Date(Date.parse(before) - 1000).toISOString()).toBe(true);
    grant(db(), { accountId: ACME, amount: '5' });
    expect(getStatement(db(), { accountId: ACME }).accountCreatedAt).toBe(created);
  });

  it('the statement lists every entry in recording order with the balance after each', () => {
    seedPrdScenario(db());
    correct(db(), { accountId: ACME, eventId: 'evt-1', targetAmount: '40', reason: 'wrong rate applied' });

    const statement = getStatement(db(), { accountId: ACME });

    expect(statement).toMatchObject({ accountId: ACME, balanceMicro: 960n * T, overdrawn: false, total: 3, limit: 20, offset: 0 });
    expect(statement.lines.map((line) => [line.seq, line.kind, line.amountMicro, line.runningMicro])).toEqual([
      [1, 'grant', 1000n * T, 1000n * T],
      [2, 'charge', -43n * T, 957n * T],
      [3, 'correction', 3n * T, 960n * T],
    ]);
    expect(statement.lines[2]).toMatchObject({ kind: 'correction', correctsSeq: 2, reason: 'wrong rate applied', targetMicro: 40n * T });
  });

  it('pages keep the right running balance and together sum to the balance', () => {
    grant(db(), { accountId: ACME, amount: '1000' });
    for (let i = 1; i <= 6; i++) grant(db(), { accountId: ACME, amount: String(i) });

    const page2 = getStatement(db(), { accountId: ACME, limit: 3, offset: 3 });

    expect(page2.total).toBe(7);
    expect(page2.lines.map((line) => [line.seq, line.runningMicro])).toEqual([
      [4, 1006n * T],
      [5, 1010n * T],
      [6, 1015n * T],
    ]);
    const all = [0, 3, 6].flatMap((offset) => getStatement(db(), { accountId: ACME, limit: 3, offset }).lines);
    expect(all.reduce((sum, line) => sum + line.amountMicro, 0n)).toBe(getBalance(db(), { accountId: ACME }).balanceMicro);
  });

  it('an offset past the end is an empty page, not an error', () => {
    seedPrdScenario(db());
    expect(getStatement(db(), { accountId: ACME, offset: 50 }).lines).toEqual([]);
  });

  it.each([
    ['limit 0', { limit: 0 }],
    ['limit above 100', { limit: 101 }],
    ['fractional limit', { limit: 2.5 }],
    ['negative offset', { offset: -1 }],
  ])('rejects %s with INVALID_INPUT', (_label, page) => {
    seedPrdScenario(db());
    expectRejected(db(), 'INVALID_INPUT', () => getStatement(db(), { accountId: ACME, ...page }));
  });

  it('D2: shows an overdrawn account as overdrawn in the statement too', () => {
    seedPrdScenario(db());
    recordUsage(db(), { ...EVT_1, eventId: 'evt-2', inputTokens: 0, outputTokens: 500_000 });
    expect(getStatement(db(), { accountId: ACME })).toMatchObject({ balanceMicro: -2043n * T, overdrawn: true });
  });
});
