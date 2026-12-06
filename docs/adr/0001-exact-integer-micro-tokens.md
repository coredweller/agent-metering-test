---
status: accepted
---

# Exact amounts as integer micro-tokens

Every amount in the ledger (grants, charges, corrections, balances) is a whole number of **micro-tokens** (1 token = 1,000,000), held as an SQLite `INTEGER` and a TypeScript `bigint`. Nothing is rounded: not when a charge is priced, not when it is stored and not when it is shown. Amounts cross the MCP boundary as exact decimal strings (`"43"`, `"0.000125"`), never as JSON numbers. We chose this because a ledger whose balance must equal the sum of its statement cannot tolerate drift, and the PRD's example (12,500 in / 3,000 out at 2/6 per 1,000 → 25 + 18 = 43) must come out exact.

What makes "no rounding" possible is a limit on **rates**: a price per 1,000 model tokens has at most 3 decimals (it is stored as a multiple of 1,000 micro-tokens). So `model tokens × price_micro_per_1k / 1000` is always a whole number of micro-tokens, and input and output are priced and kept separately. Size limits (CHECK constraints and the same checks in `src/core`) keep every product inside a signed 64-bit integer: at most 1e12 model tokens per event, a price of at most 1,000 tokens per 1,000, and |amount| at most 1e9 tokens per entry.

## Considered options

- **Floats** (`number`, `REAL`): rejected. Rounding error accumulates, and `SUM` over a statement would stop matching the balance.
- **Round each charge** to a display unit (say 0.01 token): rejected. It loses value on every small event and forces a rounding rule (half-up? banker's? per side or per event?) that the PRD does not give.
- **Arbitrary decimals** (a decimal library, or `TEXT` amounts): rejected. SQLite has no exact decimal type, so `SUM` would have to run in application code, and prices with any number of decimals would still need rounding somewhere.

## Consequences

- A rate like 0.0005 per 1,000 is rejected with `INVALID_INPUT`. If finer prices are ever needed, the unit (micro) must get smaller, which means migrating every stored amount.
- No code may use `number` for an amount. Only model-token counts, which are whole numbers well within 2^53, are `number`. Parsing and formatting live in `src/core/money.ts` only.
