import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/core/errors.js';
import { formatSignedTokens, formatTokens, parseAmount, parsePricePer1k, priceUsage } from '../src/core/money.js';

function codeOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof DomainError ? error.code : 'NOT_A_DOMAIN_ERROR';
  }
}

describe('parseAmount (decimal tokens → micro-tokens, D9)', () => {
  it.each([
    ['1000', 1_000_000_000n],
    ['0', 0n],
    ['0.000001', 1n],
    ['12.5', 12_500_000n],
    ['-3', -3_000_000n],
    ['  40  ', 40_000_000n],
    ['007', 7_000_000n],
    ['1000000000', 1_000_000_000_000_000n],
  ])('"%s" → %s', (raw, expected) => {
    expect(parseAmount(raw, 'amount')).toBe(expected);
  });

  it.each(['', '   ', 'abc', '1e3', '+5', '.5', '5.', '1,000', '1.0000001', '0x10', 'NaN', '1000000000.000001', '-1000000000.000001'])(
    'rejects "%s" with INVALID_INPUT',
    (raw) => {
      expect(codeOf(() => parseAmount(raw, 'amount'))).toBe('INVALID_INPUT');
    },
  );
});

describe('parsePricePer1k (≤ 3 decimals, > 0, D9/D15)', () => {
  it.each([
    ['2', 2_000_000n],
    ['0.001', 1_000n],
    ['0.125', 125_000n],
    ['1000', 1_000_000_000n],
  ])('"%s" → %s micro per 1k', (raw, expected) => {
    expect(parsePricePer1k(raw, 'price')).toBe(expected);
  });

  it.each(['0', '0.000', '-2', '0.0001', '1000.001', 'abc', ''])('rejects "%s" with INVALID_INPUT', (raw) => {
    expect(codeOf(() => parsePricePer1k(raw, 'price'))).toBe('INVALID_INPUT');
  });
});

describe('formatTokens (exact, no rounding, D1)', () => {
  it.each([
    [0n, '0'],
    [43_000_000n, '43'],
    [960_000_000n, '960'],
    [1n, '0.000001'],
    [-1_500n, '-0.0015'],
    [12_500_000n, '12.5'],
    [-43_000_000n, '-43'],
  ])('%s → "%s"', (micro, expected) => {
    expect(formatTokens(micro)).toBe(expected);
  });

  it.each([
    [3_000_000n, '+3'],
    [-43_000_000n, '-43'],
    [0n, '0'],
  ])('signed: %s → "%s"', (micro, expected) => {
    expect(formatSignedTokens(micro)).toBe(expected);
  });

  it('round-trips every parsed amount', () => {
    for (const raw of ['1000', '0.000001', '12.5', '-3', '957']) {
      expect(formatTokens(parseAmount(raw, 'amount'))).toBe(raw);
    }
  });
});

describe('priceUsage (tokens × price / 1,000, input and output separately)', () => {
  it('FR-03: 12,500 in at 2 + 3,000 out at 6 = 25 + 18 = 43', () => {
    const price = priceUsage(12_500, 3_000, { inputMicroPer1k: 2_000_000n, outputMicroPer1k: 6_000_000n });
    expect(price).toEqual({ inputMicro: 25_000_000n, outputMicro: 18_000_000n, totalMicro: 43_000_000n });
  });

  it.each([
    [0, 0, 0n],
    [1, 0, 1n], // 1 token at 0.001 per 1k = 0.000001 token: the smallest unit, still exact
    [999, 1, 1_000n],
  ])('%i in / %i out at 0.001 per 1k → %s micro', (input, output, expected) => {
    const price = priceUsage(input, output, { inputMicroPer1k: 1_000n, outputMicroPer1k: 1_000n });
    expect(price.totalMicro).toBe(expected);
  });
});
