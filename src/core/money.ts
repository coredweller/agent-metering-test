/**
 * Exact money (ADR 0001). The only place amounts are parsed from or formatted to decimal strings.
 * Amounts are integer micro-tokens held as bigint (1 token = 1,000,000); no float is ever used.
 */
import { LIMITS } from '../db/index.js';
import { invalidInput } from './errors.js';

export const MICRO_PER_TOKEN = 1_000_000n;
const MICRO_DIGITS = 6;
/** Amounts: up to 6 decimals (one micro-token). */
const AMOUNT_DECIMALS = 6;
/** Prices per 1,000 model tokens: up to 3 decimals, so every charge is a whole micro-token (D9). */
const PRICE_DECIMALS = 3;
/** Model tokens are priced per 1,000. */
const PRICE_UNIT = 1000n;

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

function parseDecimal(raw: string, field: string, maxDecimals: number): bigint {
  const match = DECIMAL.exec(raw.trim());
  const whole = match?.[2];
  if (match === null || whole === undefined) {
    throw invalidInput(`${field} must be a decimal number of tokens written as a string, such as "1000" or "12.5" (got "${raw}")`);
  }
  const fraction = match[3] ?? '';
  if (fraction.length > maxDecimals) {
    throw invalidInput(`${field} allows at most ${maxDecimals} decimal places (got "${raw}")`);
  }
  const magnitude = BigInt(whole) * MICRO_PER_TOKEN + BigInt(fraction.padEnd(MICRO_DIGITS, '0'));
  return match[1] === '-' ? -magnitude : magnitude;
}

/** Every amount, given or computed (a charge, a correction's difference), must fit the per-entry limit. */
export function assertAmountWithinLimit(micro: bigint, field: string): void {
  if (micro > LIMITS.maxAmountMicro || micro < -LIMITS.maxAmountMicro) {
    throw invalidInput(`${field} is larger than the limit of ${formatTokens(LIMITS.maxAmountMicro)} tokens per entry`);
  }
}

/** A signed amount of tokens ("1000", "-3", "0.000001") → micro-tokens. Within the per-entry limit. */
export function parseAmount(raw: string, field: string): bigint {
  const micro = parseDecimal(raw, field, AMOUNT_DECIMALS);
  assertAmountWithinLimit(micro, field);
  return micro;
}

/** A price in tokens per 1,000 model tokens ("2", "0.125") → micro-tokens per 1,000. Strictly > 0 (D15). */
export function parsePricePer1k(raw: string, field: string): bigint {
  const micro = parseDecimal(raw, field, PRICE_DECIMALS);
  if (micro <= 0n) throw invalidInput(`${field} must be greater than 0 (got "${raw}")`);
  if (micro > LIMITS.maxRateMicroPer1k) {
    throw invalidInput(`${field} must be at most ${formatTokens(LIMITS.maxRateMicroPer1k)} tokens per 1,000 model tokens`);
  }
  return micro;
}

/** Micro-tokens → exact decimal tokens, no trailing zeros: 43000000n → "43", -1500n → "-0.0015". */
export function formatTokens(micro: bigint): string {
  const sign = micro < 0n ? '-' : '';
  const magnitude = micro < 0n ? -micro : micro;
  const whole = magnitude / MICRO_PER_TOKEN;
  const fraction = (magnitude % MICRO_PER_TOKEN).toString().padStart(MICRO_DIGITS, '0').replace(/0+$/, '');
  return fraction.length === 0 ? `${sign}${whole}` : `${sign}${whole}.${fraction}`;
}

/** Like formatTokens but always signed, for balance effects: "+3", "-43", "0". */
export function formatSignedTokens(micro: bigint): string {
  return micro > 0n ? `+${formatTokens(micro)}` : formatTokens(micro);
}

export interface RatePrices {
  readonly inputMicroPer1k: bigint;
  readonly outputMicroPer1k: bigint;
}

export interface UsagePrice {
  readonly inputMicro: bigint;
  readonly outputMicro: bigint;
  readonly totalMicro: bigint;
}

function priceTokens(tokens: number, microPer1k: bigint): bigint {
  const product = BigInt(tokens) * microPer1k;
  // Prices are whole multiples of 1,000 micro (≤ 3 decimals), so this division is always exact.
  if (product % PRICE_UNIT !== 0n) throw new Error(`Charge for ${tokens} tokens at ${microPer1k} micro/1k is not exact`);
  return product / PRICE_UNIT;
}

/** Charge = tokens × price / 1,000, input and output priced separately (FR-03: 25 + 18 = 43). */
export function priceUsage(inputTokens: number, outputTokens: number, rate: RatePrices): UsagePrice {
  const inputMicro = priceTokens(inputTokens, rate.inputMicroPer1k);
  const outputMicro = priceTokens(outputTokens, rate.outputMicroPer1k);
  return { inputMicro, outputMicro, totalMicro: inputMicro + outputMicro };
}
