/**
 * The ledger schema (PLAN.md D18). Created at startup with IF NOT EXISTS; there are no
 * migration files. There are deliberately NO triggers (D19): append-only is enforced in code.
 */

/** Per-entry and per-event limits that keep every integer calculation inside int64 (ADR 0001). */
export const LIMITS = {
  /** |amount| of one entry: 1e9 tokens, in micro-tokens. */
  maxAmountMicro: 1_000_000_000_000_000n,
  /** Model tokens in one usage event. */
  maxModelTokens: 1_000_000_000_000,
  /** A price of 1,000 tokens per 1,000 model tokens, in micro-tokens. */
  maxRateMicroPer1k: 1_000_000_000n,
} as const;

export const TABLES = ['accounts', 'rates', 'entries', 'grants', 'charges', 'corrections', 'idempotency_keys'] as const;
export type TableName = (typeof TABLES)[number];

const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

/**
 * A shared `entries` table (what every entry has: order, account, kind, signed amount) plus one
 * table per kind for its own details. Grants are positive, charges ≤ 0, corrections carry the
 * signed difference they make, so balance = SUM(entries.amount_micro).
 *
 * Each kind table repeats (account_id, kind) only so a composite FK can prove the detail row
 * belongs to an entry of the same account and kind. A correction's second FK, with
 * corrects_kind ∈ {grant, charge}, stops it targeting a correction or another account's entry.
 */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id         TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  created_at TEXT NOT NULL DEFAULT ${NOW}
) STRICT;

CREATE TABLE IF NOT EXISTS rates (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  model               TEXT    NOT NULL CHECK (length(model) BETWEEN 1 AND 128),
  input_micro_per_1k  INTEGER NOT NULL
    CHECK (input_micro_per_1k  BETWEEN 1000 AND ${LIMITS.maxRateMicroPer1k} AND input_micro_per_1k  % 1000 = 0),
  output_micro_per_1k INTEGER NOT NULL
    CHECK (output_micro_per_1k BETWEEN 1000 AND ${LIMITS.maxRateMicroPer1k} AND output_micro_per_1k % 1000 = 0),
  created_at          TEXT    NOT NULL DEFAULT ${NOW}
) STRICT;
-- Current rate per model = highest id for that model.
CREATE INDEX IF NOT EXISTS rates_model_id ON rates (model, id);

CREATE TABLE IF NOT EXISTS entries (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id   TEXT    NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  kind         TEXT    NOT NULL CHECK (kind IN ('grant', 'charge', 'correction')),
  amount_micro INTEGER NOT NULL
    CHECK (amount_micro BETWEEN -${LIMITS.maxAmountMicro} AND ${LIMITS.maxAmountMicro}),
  created_at   TEXT    NOT NULL DEFAULT ${NOW},
  CONSTRAINT grant_is_positive    CHECK (kind <> 'grant'  OR amount_micro > 0),
  CONSTRAINT charge_is_not_credit CHECK (kind <> 'charge' OR amount_micro <= 0),
  UNIQUE (seq, account_id, kind)
) STRICT;
-- Balance and statement per account, in recording order (D17).
CREATE INDEX IF NOT EXISTS entries_account_seq ON entries (account_id, seq);

CREATE TABLE IF NOT EXISTS grants (
  seq        INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'grant' CHECK (kind = 'grant'),
  reason     TEXT CHECK (length(reason) BETWEEN 1 AND 500),
  FOREIGN KEY (seq, account_id, kind) REFERENCES entries (seq, account_id, kind) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS charges (
  seq           INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL,
  kind          TEXT    NOT NULL DEFAULT 'charge' CHECK (kind = 'charge'),
  event_id      TEXT    NOT NULL CHECK (length(event_id) BETWEEN 1 AND 128),
  execution_id  TEXT    NOT NULL CHECK (length(execution_id) BETWEEN 1 AND 128),
  rate_id       INTEGER NOT NULL REFERENCES rates (id) ON DELETE RESTRICT,
  input_tokens  INTEGER NOT NULL CHECK (input_tokens  BETWEEN 0 AND ${LIMITS.maxModelTokens}),
  output_tokens INTEGER NOT NULL CHECK (output_tokens BETWEEN 0 AND ${LIMITS.maxModelTokens}),
  FOREIGN KEY (seq, account_id, kind) REFERENCES entries (seq, account_id, kind) ON DELETE RESTRICT,
  UNIQUE (account_id, event_id)
) STRICT;
-- explain_execution: the charges of one execution.
CREATE INDEX IF NOT EXISTS charges_account_execution ON charges (account_id, execution_id);
CREATE INDEX IF NOT EXISTS charges_rate_id ON charges (rate_id);

CREATE TABLE IF NOT EXISTS corrections (
  seq           INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL,
  kind          TEXT    NOT NULL DEFAULT 'correction' CHECK (kind = 'correction'),
  corrects_seq  INTEGER NOT NULL,
  corrects_kind TEXT    NOT NULL CHECK (corrects_kind IN ('grant', 'charge')),
  target_micro  INTEGER NOT NULL CHECK (target_micro BETWEEN 0 AND ${LIMITS.maxAmountMicro}),
  reason        TEXT    NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  CHECK (corrects_seq < seq),
  FOREIGN KEY (seq, account_id, kind) REFERENCES entries (seq, account_id, kind) ON DELETE RESTRICT,
  FOREIGN KEY (corrects_seq, account_id, corrects_kind) REFERENCES entries (seq, account_id, kind) ON DELETE RESTRICT
) STRICT;
-- Corrections of one original entry.
CREATE INDEX IF NOT EXISTS corrections_corrects_seq ON corrections (corrects_seq);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  account_id     TEXT    NOT NULL,
  idempotency_id TEXT    NOT NULL CHECK (length(idempotency_id) BETWEEN 1 AND 128),
  seq            INTEGER NOT NULL UNIQUE,
  kind           TEXT    NOT NULL CHECK (kind IN ('grant', 'correction')),
  PRIMARY KEY (account_id, idempotency_id),
  FOREIGN KEY (seq, account_id, kind) REFERENCES entries (seq, account_id, kind) ON DELETE RESTRICT
) STRICT, WITHOUT ROWID;
`;
