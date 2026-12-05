import { describe, expect, it } from 'vitest';
import { correct, type CorrectInput, getBalance, grant } from '../src/core/index.js';
import { tableCounts } from '../src/db/index.js';
import { expectRejected, T, useFreshDb } from './helpers.js';
import { ACME, seedPrdScenario } from './prd.js';

const FIX_EVT_1: CorrectInput = { accountId: ACME, eventId: 'evt-1', targetAmount: '40', reason: 'wrong rate applied' };

describe('FR-05 corrections (D8, D11)', () => {
  const db = useFreshDb();

  it('PRD: correcting evt-1 to 40 records +3 and the balance becomes 960', () => {
    seedPrdScenario(db());

    const result = correct(db(), FIX_EVT_1);

    expect(result.replayed).toBe(false);
    expect(result.original).toMatchObject({ kind: 'charge', seq: 2, amountMicro: -43n * T });
    expect(result.correction).toMatchObject({
      kind: 'correction',
      seq: 3,
      amountMicro: 3n * T,
      correctsSeq: 2,
      correctsKind: 'charge',
      targetMicro: 40n * T,
      reason: 'wrong rate applied',
    });
    expect(result.effectiveBeforeMicro).toBe(43n * T);
    expect(result.effectiveAfterMicro).toBe(40n * T);
    expect(result.balanceMicro).toBe(960n * T);
  });

  it('identifies the original by entry seq as well as by event ID', () => {
    seedPrdScenario(db());
    const result = correct(db(), { accountId: ACME, entrySeq: 2, targetAmount: '40', reason: 'wrong rate applied' });
    expect(result.correction.amountMicro).toBe(3n * T);
  });

  it('corrections chain: each one moves the original from its current effective amount', () => {
    seedPrdScenario(db());
    correct(db(), FIX_EVT_1);

    const second = correct(db(), { ...FIX_EVT_1, targetAmount: '50', reason: 'rate was right after all' });

    expect(second.correction).toMatchObject({ amountMicro: -10n * T, correctsSeq: 2 });
    expect(second.effectiveBeforeMicro).toBe(40n * T);
    expect(second.effectiveAfterMicro).toBe(50n * T);
    expect(second.balanceMicro).toBe(950n * T);
  });

  it('a target of 0 voids a charge', () => {
    seedPrdScenario(db());
    const result = correct(db(), { ...FIX_EVT_1, targetAmount: '0', reason: 'duplicate run' });
    expect(result.correction.amountMicro).toBe(43n * T);
    expect(result.balanceMicro).toBe(1000n * T);
  });

  it('a correction to the current amount records a 0 difference (keeps the reason on record)', () => {
    seedPrdScenario(db());
    const result = correct(db(), { ...FIX_EVT_1, targetAmount: '43', reason: 'checked: correct' });
    expect(result.correction.amountMicro).toBe(0n);
    expect(result.balanceMicro).toBe(957n * T);
  });

  it('grants follow the same rules: down, up, and to 0', () => {
    grant(db(), { accountId: ACME, amount: '1000' });

    expect(correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '800', reason: 'over-granted' }).correction.amountMicro).toBe(-200n * T);
    expect(correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '1200', reason: 'promo' }).correction.amountMicro).toBe(400n * T);
    expect(correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '0', reason: 'cancelled' }).balanceMicro).toBe(0n);
  });

  it('rejects correcting a correction with CANNOT_CORRECT_CORRECTION, naming the original', () => {
    seedPrdScenario(db());
    correct(db(), FIX_EVT_1);

    const error = expectRejected(db(), 'CANNOT_CORRECT_CORRECTION', () =>
      correct(db(), { accountId: ACME, entrySeq: 3, targetAmount: '0', reason: 'undo' }),
    );
    expect(error.message).toContain('entry 2');
  });

  it.each([
    ['an unknown seq', { entrySeq: 99 }],
    ['an unknown event ID', { eventId: 'evt-404' }],
  ])('rejects %s with ENTRY_NOT_FOUND', (_label, target) => {
    seedPrdScenario(db());
    expectRejected(db(), 'ENTRY_NOT_FOUND', () =>
      correct(db(), { accountId: ACME, targetAmount: '0', reason: 'x', ...target }),
    );
  });

  it("D10: another account's entry is not found", () => {
    seedPrdScenario(db());
    grant(db(), { accountId: 'globex', amount: '5' });
    expectRejected(db(), 'ENTRY_NOT_FOUND', () =>
      correct(db(), { accountId: 'globex', entrySeq: 2, targetAmount: '0', reason: 'x' }),
    );
  });

  it.each([
    ['both seq and event ID', { entrySeq: 2, eventId: 'evt-1' }],
    ['neither seq nor event ID', { eventId: undefined }],
    ['a negative target', { targetAmount: '-1' }],
    ['a target with 7 decimals', { targetAmount: '40.0000001' }],
    ['a blank reason', { reason: '   ' }],
    ['seq 0', { eventId: undefined, entrySeq: 0 }],
    ['a fractional seq', { eventId: undefined, entrySeq: 2.5 }],
  ])('rejects %s with INVALID_INPUT', (_label, change) => {
    seedPrdScenario(db());
    expectRejected(db(), 'INVALID_INPUT', () => correct(db(), { ...FIX_EVT_1, ...change }));
  });

  describe('idempotency (D11)', () => {
    it('replaying with the same idempotency ID and payload records nothing new', () => {
      seedPrdScenario(db());
      const first = correct(db(), { ...FIX_EVT_1, idempotencyId: 'fix-1' });
      const before = tableCounts(db());

      const replay = correct(db(), { ...FIX_EVT_1, idempotencyId: 'fix-1' });

      expect(replay.replayed).toBe(true);
      expect(replay.correction).toEqual(first.correction);
      expect(replay.effectiveBeforeMicro).toBe(43n * T);
      expect(replay.effectiveAfterMicro).toBe(40n * T);
      expect(tableCounts(db())).toEqual(before);
      expect(getBalance(db(), { accountId: ACME }).balanceMicro).toBe(960n * T);
    });

    it('a replay after a later correction still returns the original result', () => {
      seedPrdScenario(db());
      correct(db(), { ...FIX_EVT_1, idempotencyId: 'fix-1' });
      correct(db(), { ...FIX_EVT_1, targetAmount: '30', reason: 'second fix' });

      const replay = correct(db(), { ...FIX_EVT_1, idempotencyId: 'fix-1' });

      expect(replay.replayed).toBe(true);
      expect(replay.correction.amountMicro).toBe(3n * T);
      expect(replay.balanceMicro).toBe(970n * T);
    });

    it.each([
      ['a different target', { targetAmount: '41' }],
      ['a different reason', { reason: 'other' }],
      ['a different original', { eventId: undefined, entrySeq: 1 }],
    ])('the same idempotency ID with %s is a CONFLICT', (_label, change) => {
      seedPrdScenario(db());
      correct(db(), { ...FIX_EVT_1, idempotencyId: 'fix-1' });
      expectRejected(db(), 'CONFLICT', () => correct(db(), { ...FIX_EVT_1, idempotencyId: 'fix-1', ...change }));
    });

    it("reusing a grant's idempotency ID for a correction is a CONFLICT", () => {
      grant(db(), { accountId: ACME, amount: '1000', idempotencyId: 'op-1' });
      expectRejected(db(), 'CONFLICT', () =>
        correct(db(), { accountId: ACME, entrySeq: 1, targetAmount: '900', reason: 'x', idempotencyId: 'op-1' }),
      );
    });
  });
});
