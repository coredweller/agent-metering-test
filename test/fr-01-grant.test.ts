import { describe, expect, it } from 'vitest';
import { correct, explainExecution, getBalance, getStatement, grant, recordUsage } from '../src/core/index.js';
import { tableCounts } from '../src/db/index.js';
import { expectRejected, T, useFreshDb } from './helpers.js';
import { ACME, EVT_1, MODEL_A } from './prd.js';

describe('FR-01 grant tokens (UC-01, D16)', () => {
  const db = useFreshDb();

  it('PRD: granting 1,000 to acme creates the account with balance 1,000', () => {
    const result = grant(db(), { accountId: ACME, amount: '1000' });

    expect(result.accountCreated).toBe(true);
    expect(result.replayed).toBe(false);
    expect(result.grant).toMatchObject({ kind: 'grant', accountId: ACME, amountMicro: 1000n * T, seq: 1 });
    expect(result.balanceMicro).toBe(1000n * T);
    expect(getBalance(db(), { accountId: ACME })).toMatchObject({ accountId: ACME, balanceMicro: 1000n * T, overdrawn: false });
  });

  it('a second grant adds to the existing account without creating another', () => {
    grant(db(), { accountId: ACME, amount: '1000' });
    const result = grant(db(), { accountId: ACME, amount: '250.5', reason: 'top-up' });

    expect(result.accountCreated).toBe(false);
    expect(result.grant.reason).toBe('top-up');
    expect(result.balanceMicro).toBe(1250_500_000n);
    expect(tableCounts(db()).accounts).toBe(1);
  });

  it('trims the account ID and keeps it case-sensitive', () => {
    grant(db(), { accountId: '  acme  ', amount: '10' });
    expect(getBalance(db(), { accountId: 'acme' }).balanceMicro).toBe(10n * T);

    const upper = grant(db(), { accountId: 'ACME', amount: '5' });
    expect(upper.accountCreated).toBe(true);
    expect(tableCounts(db()).accounts).toBe(2);
  });

  it.each([
    ['missing', undefined],
    ['zero', '0'],
    ['zero with decimals', '0.000000'],
    ['negative', '-5'],
    ['smallest negative', '-0.000001'],
    ['more than 6 decimals', '1.0000001'],
    ['not a number', 'lots'],
    ['over the per-entry limit', '1000000001'],
  ])('rejects a %s amount with INVALID_INPUT and creates no account', (_label, amount) => {
    expectRejected(db(), 'INVALID_INPUT', () => grant(db(), { accountId: 'new-co', amount }));
    expect(tableCounts(db()).accounts).toBe(0);
  });

  it.each(['', '   ', 'x'.repeat(129)])('rejects account ID "%s" with INVALID_INPUT', (accountId) => {
    expectRejected(db(), 'INVALID_INPUT', () => grant(db(), { accountId, amount: '1' }));
  });

  it('replaying the first grant (same idempotency ID and payload) creates no duplicate', () => {
    const first = grant(db(), { accountId: ACME, amount: '1000', idempotencyId: 'grant-1' });
    const before = tableCounts(db());

    const replay = grant(db(), { accountId: ACME, amount: '1000', idempotencyId: 'grant-1' });

    expect(replay.replayed).toBe(true);
    expect(replay.accountCreated).toBe(false);
    expect(replay.grant).toEqual(first.grant);
    expect(replay.balanceMicro).toBe(1000n * T);
    expect(tableCounts(db())).toEqual(before);
  });

  it.each([
    ['a different amount', { amount: '999' }],
    ['a different reason', { amount: '1000', reason: 'other' }],
  ])('rejects the same idempotency ID with %s as CONFLICT', (_label, change) => {
    grant(db(), { accountId: ACME, amount: '1000', idempotencyId: 'grant-1' });
    const error = expectRejected(db(), 'CONFLICT', () =>
      grant(db(), { accountId: ACME, idempotencyId: 'grant-1', ...change }),
    );
    expect(error.message).toContain('grant-1');
  });

  it('scopes idempotency IDs per account (D10)', () => {
    grant(db(), { accountId: ACME, amount: '1000', idempotencyId: 'grant-1' });
    const other = grant(db(), { accountId: 'globex', amount: '5', idempotencyId: 'grant-1' });
    expect(other.replayed).toBe(false);
    expect(other.accountCreated).toBe(true);
  });

  it('an account remains after its grants are corrected to 0', () => {
    grant(db(), { accountId: ACME, amount: '1000' });
    correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '0', reason: 'granted in error' });

    expect(getBalance(db(), { accountId: ACME })).toMatchObject({ accountId: ACME, balanceMicro: 0n, overdrawn: false });
    expect(tableCounts(db()).accounts).toBe(1);
  });

  describe('every other operation rejects an unknown account with ACCOUNT_NOT_FOUND', () => {
    it.each([
      ['recordUsage', () => recordUsage(db(), { ...EVT_1, accountId: 'nobody' })],
      ['correct', () => correct(db(), { accountId: 'nobody', entrySeq: 1, targetAmount: '0', reason: 'x' })],
      ['getBalance', () => getBalance(db(), { accountId: 'nobody' })],
      ['getStatement', () => getStatement(db(), { accountId: 'nobody' })],
      ['explainExecution', () => explainExecution(db(), { accountId: 'nobody', executionId: 'run-17' })],
    ])('%s', (_operation, run) => {
      grant(db(), { accountId: ACME, amount: '1000' });
      const error = expectRejected(db(), 'ACCOUNT_NOT_FOUND', run);
      expect(error.message).toContain('"nobody"');
    });

    it('including an account that differs only by case', () => {
      grant(db(), { accountId: ACME, amount: '1000' });
      expectRejected(db(), 'ACCOUNT_NOT_FOUND', () => getBalance(db(), { accountId: 'Acme' }));
    });
  });

  it('usage on an unknown account is rejected before the rate is checked', () => {
    // No account and no rate: the account error wins, so the caller fixes the right thing first.
    expectRejected(db(), 'ACCOUNT_NOT_FOUND', () => recordUsage(db(), { ...EVT_1, model: MODEL_A }));
  });
});
