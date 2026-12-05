/**
 * NFR suite (PLAN.md Tests): 25 randomized small events checked against an independent BigInt
 * hand calculation; retries leave everything unchanged; the statement sums to the balance.
 *
 * The generator is seeded, so a failure reproduces exactly: rerun with the seed in the test name.
 */
import { describe, expect, it } from 'vitest';
import { correct, getBalance, getStatement, grant, recordUsage, setRate, type StatementInput } from '../src/core/index.js';
import { type Db, type StatementRow, tableCounts } from '../src/db/index.js';
import { expectEveryEntryHasOneKindRow, useFreshDb } from './helpers.js';

const SEED = 0x5eed_2026;
const EVENT_COUNT = 25;
const ACCOUNTS = ['acme', 'globex'] as const;
const MODELS = ['model-a', 'model-b', 'model-c'] as const;

/** mulberry32: small, fast, deterministic. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Independent of src/core/money.ts on purpose. Prices are held in milli-tokens per 1,000 model
 * tokens, so one model token costs exactly `milli` micro-tokens: charge = tokens × milli.
 */
const hand = {
  /** 12345n milli → "12.345" */
  price: (milli: bigint): string => `${milli / 1000n}.${(milli % 1000n).toString().padStart(3, '0')}`,
  /** 1500000n micro → "1.500000" */
  amount: (micro: bigint): string => `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, '0')}`,
  charge: (inputTokens: number, outputTokens: number, rate: Rate): bigint =>
    BigInt(inputTokens) * rate.inputMilli + BigInt(outputTokens) * rate.outputMilli,
};

interface Rate {
  readonly inputMilli: bigint;
  readonly outputMilli: bigint;
}

interface Charge {
  readonly account: string;
  readonly eventId: string;
  /** Current effective size (positive), after any corrections. */
  effectiveMicro: bigint;
}

/** A call that can be repeated to prove retries change nothing. */
type Retry = () => { readonly replayed: boolean; readonly balanceMicro: bigint };

/** The hand ledger: per-account balance and the signed amount of every entry, in order. */
class HandLedger {
  readonly rates = new Map<string, Rate>();
  readonly charges: Charge[] = [];
  readonly entries = new Map<string, bigint[]>(ACCOUNTS.map((account) => [account, []]));

  record(account: string, amountMicro: bigint): void {
    this.entriesOf(account).push(amountMicro);
  }

  balance(account: string): bigint {
    return this.entriesOf(account).reduce((sum, amount) => sum + amount, 0n);
  }

  entriesOf(account: string): bigint[] {
    const list = this.entries.get(account);
    if (list === undefined) throw new Error(`unknown account ${account}`);
    return list;
  }
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error('pick() from an empty list');
  return item;
}

function between(random: () => number, min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}

function randomRate(random: () => number): Rate {
  // 0.001 to 20 tokens per 1,000 model tokens, up to 3 decimals.
  return { inputMilli: BigInt(between(random, 1, 20_000)), outputMilli: BigInt(between(random, 1, 20_000)) };
}

/** Every statement line for one account, read in pages of 7 to exercise paging. */
function fullStatement(db: Db, accountId: string): StatementRow[] {
  const lines: StatementRow[] = [];
  for (;;) {
    const input: StatementInput = { accountId, limit: 7, offset: lines.length };
    const page = getStatement(db, input);
    lines.push(...page.lines);
    if (lines.length >= page.total || page.lines.length === 0) return lines;
  }
}

describe(`NFR: ${EVENT_COUNT} randomized events vs a BigInt hand calculation (seed ${SEED.toString(16)})`, () => {
  const db = useFreshDb();

  it('every charge, correction and balance matches; retries change nothing; statement SUM = balance', () => {
    const random = prng(SEED);
    const ledger = new HandLedger();
    const retries: Retry[] = [];

    // Setup (not counted): open both accounts and price every model.
    for (const account of ACCOUNTS) {
      const amountMicro = 1000n * 1_000_000n;
      grant(db(), { accountId: account, amount: hand.amount(amountMicro) });
      ledger.record(account, amountMicro);
    }
    for (const model of MODELS) {
      const rate = randomRate(random);
      setRate(db(), { model, inputPricePer1k: hand.price(rate.inputMilli), outputPricePer1k: hand.price(rate.outputMilli) });
      ledger.rates.set(model, rate);
    }

    const kinds = { usage: 0, grant: 0, rate: 0, correction: 0 };
    for (let n = 1; n <= EVENT_COUNT; n += 1) {
      const roll = random();
      const account = pick(random, ACCOUNTS);

      if (roll < 0.55 || ledger.charges.length === 0) {
        kinds.usage += 1;
        const model = pick(random, MODELS);
        const rate = ledger.rates.get(model);
        if (rate === undefined) throw new Error(`no hand rate for ${model}`);
        const input = {
          accountId: account,
          eventId: `evt-${n}`,
          executionId: `run-${between(random, 1, 5)}`,
          model,
          inputTokens: between(random, 0, 50_000),
          outputTokens: between(random, 0, 20_000),
        };
        const expected = hand.charge(input.inputTokens, input.outputTokens, rate);

        const result = recordUsage(db(), input);

        ledger.record(account, -expected);
        ledger.charges.push({ account, eventId: input.eventId, effectiveMicro: expected });
        expect(result.replayed).toBe(false);
        expect(result.price.totalMicro).toBe(expected);
        expect(result.charge.amountMicro).toBe(-expected);
        expect(result.balanceMicro).toBe(ledger.balance(account));
        retries.push(() => recordUsage(db(), input));
      } else if (roll < 0.7) {
        kinds.grant += 1;
        const amountMicro = BigInt(between(random, 1, 500_000_000));
        const input = { accountId: account, amount: hand.amount(amountMicro), idempotencyId: `grant-${n}` };

        const result = grant(db(), input);

        ledger.record(account, amountMicro);
        expect(result.grant.amountMicro).toBe(amountMicro);
        expect(result.balanceMicro).toBe(ledger.balance(account));
        retries.push(() => grant(db(), input));
      } else if (roll < 0.8) {
        // A new rate version: later usage uses it, earlier charges keep theirs.
        kinds.rate += 1;
        const model = pick(random, MODELS);
        const rate = randomRate(random);
        setRate(db(), { model, inputPricePer1k: hand.price(rate.inputMilli), outputPricePer1k: hand.price(rate.outputMilli) });
        ledger.rates.set(model, rate);
      } else {
        kinds.correction += 1;
        const charge = pick(random, ledger.charges);
        // Anywhere from voiding it (0%) to doubling it (200%).
        const targetMicro = (charge.effectiveMicro * BigInt(between(random, 0, 200))) / 100n;
        const input = {
          accountId: charge.account,
          eventId: charge.eventId,
          targetAmount: hand.amount(targetMicro),
          reason: `nfr correction ${n}`,
          idempotencyId: `fix-${n}`,
        };
        // Lowering a charge credits the account by the difference; raising it debits.
        const expectedDifference = charge.effectiveMicro - targetMicro;

        const result = correct(db(), input);

        ledger.record(charge.account, expectedDifference);
        expect(result.effectiveBeforeMicro).toBe(charge.effectiveMicro);
        expect(result.effectiveAfterMicro).toBe(targetMicro);
        expect(result.correction.amountMicro).toBe(expectedDifference);
        expect(result.balanceMicro).toBe(ledger.balance(charge.account));
        charge.effectiveMicro = targetMicro;
        retries.push(() => correct(db(), input));
      }

      expectEveryEntryHasOneKindRow(db());
    }

    // The seed must actually exercise the mix; if a new seed doesn't, pick another.
    expect(kinds.usage).toBeGreaterThan(0);
    expect(kinds.grant).toBeGreaterThan(0);
    expect(kinds.rate).toBeGreaterThan(0);
    expect(kinds.correction).toBeGreaterThan(0);

    // Retries, in reverse order and twice each: all replayed, nothing recorded, balances unchanged.
    const before = tableCounts(db());
    for (const retry of [...retries].reverse()) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(retry().replayed).toBe(true);
      }
    }
    expect(tableCounts(db())).toEqual(before);

    for (const account of ACCOUNTS) {
      const balance = getBalance(db(), { accountId: account });
      const lines = fullStatement(db(), account);
      const statementSum = lines.reduce((sum, line) => sum + line.amountMicro, 0n);
      const last = lines.at(-1);

      expect(balance.balanceMicro).toBe(ledger.balance(account));
      expect(balance.overdrawn).toBe(ledger.balance(account) < 0n);
      expect(lines.map((line) => line.amountMicro)).toEqual(ledger.entriesOf(account));
      expect(statementSum).toBe(balance.balanceMicro);
      expect(last?.runningMicro).toBe(balance.balanceMicro);
      // D17: recording order, strictly increasing seq.
      const seqs = lines.map((line) => line.seq);
      expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
    }
  });
});
