# Plan: Agent Metering & Billing (from grilled PRD v0.1.0)

## Context
The user grilled the PRD (grill-with-docs = grilling + domain-modeling) so that every ambiguity is
settled before a ~4-hour build. The repo is empty apart from README.md and CLAUDE.md. Outcome: an
append-only token ledger, reachable by an AI assistant over MCP, with docs (GLOSSARY.md and ADRs)
that capture the language and decisions settled in this session.

## Decisions settled in the grilling
| # | Decision |
|---|---|
| D1 | Exact amounts: no rounding in the ledger, only when displayed |
| D2 | Balance may go negative; usage is always recorded and the account is shown as **overdrawn** |
| D3 | Assistant access = MCP server (stdio), **single profile**: every tool, including record_usage, is visible to every client |
| D4 | TypeScript + SQLite (single local file) |
| D5 | Each charge is priced at the rate in effect when the event is **first recorded**; the charge stores that rate version |
| D6 | Usage on a model with no rate is rejected, nothing recorded; the runtime retries |
| D7 | Same (account, event ID): identical payload → replay the original result; different payload → conflict, no change |
| D8 | Corrections give a **target amount** (≥ 0, up or down). The service records the difference from the current effective amount. Corrections chain (correct the original again, never a correction). 0 = void. Corrections to grants follow the same rules. A new grant itself must be > 0 (see D16) |
| D9 | Amounts are integer **micro-tokens** (1 token = 1,000,000). Rates allow at most 3 decimals per 1,000 model tokens, so charges are exact integers |
| D10 | IDs are scoped per account: (account, event ID) is unique, an execution is identified by (account, execution ID), and every query names the account |
| D11 | Grants and corrections accept an optional `idempotency-id` (same replay/conflict rule as D7) |
| D12 | Balance = SUM of ledger entries; no balance is stored |
| D13 | A 0/0 model-token event is valid (0 charge). Negative, fractional or non-numeric counts are malformed |
| D14 | Execution cost = effective cost (originals plus corrections), shown with the originals, corrections and reasons |
| D15 | A rate needs a model name, input price and output price, each strictly > 0. Note: free models would call for stricter access controls |
| D16 | No `create_account`. A grant to an unknown account ID creates the account in the same transaction (ID trimmed, case-sensitive). A grant amount must be > 0 (UC-01/FR-01): a missing, zero or negative amount is rejected with `INVALID_INPUT` and nothing is recorded. An account therefore always starts with a positive grant. A rejected grant (invalid input or conflict) creates no account. An account persists even if its grants are later corrected to 0. Usage, corrections and queries for an unknown account are rejected with `ACCOUNT_NOT_FOUND` (matches UC-01) |
| D17 | Statement order = recording sequence (monotonic), which is stable by construction |
| D18 | Schema is a shared `entries` table (one row per ledger entry: seq, account, kind, signed amount) plus one table per kind (`grants`, `charges`, `corrections`) and `idempotency_keys`. No column is NULL just because of the row's kind. Values derivable from other columns (a charge's model, its input/output split) are not stored |
| D19 | **No database triggers.** Append-only is enforced in code: only `src/db.ts` holds the SQLite connection, and it exposes no UPDATE, DELETE, REPLACE or upsert-update. A guard test fails if any appears. Derived amounts (charge = tokens × rate, correction = target − effective) are computed and checked in `src/core`. CHECK, UNIQUE and FOREIGN KEY constraints stay |
| D20 | A rate is at most **1,000 tokens per 1,000 model tokens** (1 token per model token), for input and output alike. This is a sanity limit against units mistakes (a price per model token entered as per 1,000, or a price entered in micro-tokens), not overflow protection: charges are computed as BigInt, and the per-entry limit (\|amount\| ≤ 1e9 tokens) is what keeps stored amounts in range. Accepted consequence: the higher a model's rate, the fewer model tokens fit in one event before its charge passes the per-entry limit and `record_usage` rejects it with `INVALID_INPUT` (1e9 model tokens at the cap; 1e8 at 10,000 per 1k). Raise the cap only if a token becomes a much smaller unit than a model token. The CHECK is fixed when a ledger file is created, so existing files would have to be recreated |

## Docs to write first (domain-modeling)
- `GLOSSARY.md`: the PRD terms (Account, Token, Model token, Execution, Usage event, Rate, Grant, Charge, Correction, Statement), sharpened by the decisions above, plus **Overdrawn**, **Effective amount** (an entry's original amount plus its corrections), **Rate version**, **Idempotency ID**, and **Micro-token** (the smallest unit of a token). No implementation detail.
- `docs/adr/0001-exact-integer-micro-tokens.md`: D1/D9 (vs per-charge rounding and arbitrary decimals).
- `docs/adr/0002-mcp-only-single-profile.md`: D3 (vs HTTP ingest and three profiles). Records that record_usage and the operator tools are visible to the owner's assistant, as an accepted risk while auth is out of scope.
- `docs/adr/0003-append-only-ledger-target-corrections.md`: D8/D12/D18/D19 (no in-place edits, derived balance, base + kind tables, append-only enforced in code with no triggers).

## Architecture
- **`src/db.ts`**: `node:sqlite` (Node ≥ 24.10 for `setAuthorizer`, no native deps). The only module that imports `node:sqlite`; `Db` is an opaque handle, so nothing outside this file can run SQL. Tables (D18), all `STRICT`:
  - `accounts(id PK, created_at)`
  - `rates(id PK AUTOINCREMENT, model, input_micro_per_1k, output_micro_per_1k, created_at)`: append-only versions; the latest per model is current. Prices are > 0 and a multiple of 1,000 micro (≤ 3 decimals, D9)
  - `entries(seq PK AUTOINCREMENT, account_id FK, kind ∈ grant|charge|correction, amount_micro signed, created_at, UNIQUE(seq, account_id, kind))`: balance = `SUM(amount_micro)`; grants > 0, charges ≤ 0
  - `grants(seq PK, account_id, kind='grant', reason?)`
  - `charges(seq PK, account_id, kind='charge', event_id, execution_id, rate_id FK, input_tokens, output_tokens, UNIQUE(account_id, event_id))`
  - `corrections(seq PK, account_id, kind='correction', corrects_seq, corrects_kind ∈ grant|charge, target_micro ≥ 0, reason)`
  - `idempotency_keys(account_id, idempotency_id, seq UNIQUE, kind ∈ grant|correction, PK(account_id, idempotency_id))`
  - each kind table and `idempotency_keys` has `FK(seq, account_id, kind) → entries`, so a detail row can only attach to an entry of its own kind and account; a correction's `FK(corrects_seq, account_id, corrects_kind) → entries` stops it targeting a correction or another account's entry
  - size limits (CHECK): ≤ 1e12 model tokens per event and |amount| ≤ 1e9 tokens per entry keep integer maths in range; price ≤ 1,000 tokens per 1k is a sanity limit (D20)
  - no triggers (D19); exposes only SELECT and plain INSERT functions; read integers as BigInt
- **`src/core/`**: pure domain operations, each run in a single transaction:
  `grant`, `setRate`, `recordUsage`, `correct`, `getBalance`, `getStatement`, `explainExecution`, `listRates`.
  There is no `createAccount`: after validation, `grant` inserts the `accounts` row inside its transaction if it is missing (`INSERT ... ON CONFLICT DO NOTHING`).
  Validation happens before any write. Errors are a typed `DomainError` (code + human message: `ACCOUNT_NOT_FOUND`, `NO_RATE`, `CONFLICT`, `INVALID_INPUT`, `ENTRY_NOT_FOUND`, `CANNOT_CORRECT_CORRECTION`).
  Charge = `tokens × rate_micro_per_1k / 1000`, with input and output computed and stored separately (FR-03 example: 25 + 18 = 43).
  Amount parsing/formatting lives in `src/core/money.ts`: decimal string ⇄ micro-token BigInt, with no floats anywhere.
- **`src/mcp/server.ts`**: `@modelcontextprotocol/sdk` stdio server, one tool per core operation (no `create_account` tool; the `grant` tool description says it creates the account if needed). Tool descriptions say which persona each tool is for. Results include text plus `structuredContent`. A `DomainError` becomes `isError: true` with a clear message (UC-04's "says so clearly").
- **No OpenAPI spec**: MCP tools describe themselves. `tools/list` returns each tool's JSON Schema `inputSchema` and `outputSchema`, generated from the zod schemas in `server.ts`. OpenAPI describes HTTP APIs, which D3 ruled out.
- **`scripts/seed.ts`**: the PRD scenario: grant 1,000 to acme (which creates it), model-a at 2/6, evt-1/run-17 → 957, plus an optional correction to 40 → 960.

## Agent guidance (for all 3 PRD personas)
Agents learn how to use the server in two layers:
- **MCP server `instructions`** (in `src/mcp/server.ts`, sent in the initialize result, so every MCP client receives them). Keep them short (about 15 lines) and cover the rules an agent can't guess:
  - amounts are decimal token strings (exact, up to 6 decimals); never use floats
  - every call names the account
  - `record_usage` is idempotent per (account, event ID): retrying with the same payload is safe; a different payload is a `CONFLICT`
  - a correction takes a **target amount**, not a difference, and always targets the original entry
  - what each error code means and what to do about it (for example, `NO_RATE`: ask the Operator to set a rate, then retry)
- **Skill `.claude/skills/agent-metering/SKILL.md`** (Claude clients only; Claude Code loads it automatically in this repo). It gives the step-by-step workflow for each persona, with frontmatter that triggers on balance, charge, rate, grant and correction questions:
  - **Account Owner**: balance → `get_balance`. "What did run-X cost / why did the balance drop?" → `explain_execution` (then `get_statement` if needed). Answer with the events behind the number: model, input and output model tokens, rate version, any corrections and their reasons. Say plainly when the account or execution doesn't exist. Report an overdrawn balance as overdrawn.
  - **Platform Operator**: fund an account (the first grant creates it) → `grant` with an `idempotency-id`. Set or change a price → `set_rate` (the old rate is kept; existing charges keep their rate). Fix a mistake → find the entry with `get_statement`, then `correct` it with a target amount, a reason and an `idempotency-id`. Confirm by re-reading the statement.
  - **Agent Runtime**: report each usage event once with a stable event ID; on a timeout, retry with the **identical** payload; treat `CONFLICT` as a bug, not something to retry; on `NO_RATE`, retry later once the Operator has set a rate (D6).
  - A closing note that, because of D3 (single profile), these persona boundaries are guidance only and are not enforced (see ADR 0002).

## Diagrams (`docs/architecture.md`, Mermaid, linked from the README)
- **Architecture** (`flowchart`): the 3 personas → their AI assistant or the runtime → MCP stdio → `src/mcp/server.ts` → `src/core/*` (+ `money.ts`) → `src/db.ts` (insert/select only) → SQLite (`accounts`, `rates`, `entries`, `grants`, `charges`, `corrections`, `idempotency_keys`).
- **Domain model** (`erDiagram`): Account 1–* Entry; Entry 1–0..1 Grant / Charge / Correction; Rate 1–* Charge (rate version); Correction *–1 original Entry; Entry 1–0..1 Idempotency key.
- **API journeys** (`sequenceDiagram`, one per journey):
  1. Operator: first grant creates the account (UC-01/FR-01, D16)
  2. Operator: set the rate, then change it (FR-02, D5)
  3. Runtime: record usage, with `alt` branches for a new event / identical retry → replay / different payload → `CONFLICT` / no rate → `NO_RATE` (FR-03, D6, D7)
  4. Owner: "why did our balance drop after run-17?" → `explain_execution` → answer, plus the not-found branch (FR-06)
  5. Operator: correct evt-1 to 40 → +3 recorded → balance 960 (FR-05, D8)

## Manual test harness
Both tools exercise the **real** MCP server over stdio, not `src/core` directly.
- **MCP Inspector**: `npm run inspect` → `npx @modelcontextprotocol/inspector node dist/mcp/server.js` (or `tsx src/mcp/server.ts`). It opens a browser UI that lists every tool with its schema, shows the server `instructions`, and calls any tool showing the raw result or error. Use it for ad-hoc checks per persona.
- **Scenario script `scripts/scenario.ts`**: `npm run scenario`. It uses an MCP SDK client over stdio against a fresh temp DB and replays the PRD journeys in order, printing each call, its result and the statement plus balance afterwards:
  1. Operator: grant 1,000 to acme (creates it) → 1,000; a 0 grant to a new account → `INVALID_INPUT`, no account
  2. Operator: set model-a to 2/6
  3. Runtime: evt-1/run-17 (12,500 in / 3,000 out) → 43 (25 + 18), balance 957; identical retry → same result, 957; same event ID with a different payload → `CONFLICT`; usage on an unpriced model → `NO_RATE`, nothing recorded
  4. Owner: `explain_execution` run-17 → 43 with its event; an unknown execution or account → clear not-found
  5. Operator: correct evt-1 to 40, reason "wrong rate applied" → +3, balance 960; statement shows 43 and +3 with its reason
  
  It checks each expected value and exits non-zero on a mismatch, so it doubles as an end-to-end smoke check. It does not replace the Vitest suites.
- The real-assistant check (Claude Code connected over `.mcp.json`) stays under Verification.

## Tests (Vitest)
- One suite per FR (FR-01 to FR-05) using the PRD's input/output examples verbatim, plus every exception path, asserting that nothing is recorded on rejection.
- Account creation (D16): the first grant creates the account; a missing, 0 or negative grant to a new account is rejected with `INVALID_INPUT` and leaves no account row (nor does any other rejected grant); correcting a grant to 0 is still allowed and the account remains; usage, corrections and queries for an unknown account return `ACCOUNT_NOT_FOUND`; replaying the first grant creates no duplicate.
- Append-only guard (D19): no SQL in `src/` contains UPDATE, DELETE, REPLACE or DROP; only `src/db.ts` imports `node:sqlite`; every `entries` row has exactly one kind row after each operation.
- NFR suite: **25** randomized small events checked against an independent BigInt hand calculation; repeated retries leave the balance unchanged; the SUM recomputed from the statement equals getBalance. (Increase 25 only if a case for it is made to the user.)
- MCP smoke test (FR-06) through the SDK's in-memory transport: balance, explain_execution, and the not-found messages; the server returns non-empty `instructions`, and every tool in `tools/list` has an input schema.

## README
Setup in 3 commands (`npm install`, `npm run seed`, `npm test`), then `npm run scenario` / `npm run inspect` to exercise it, a Claude Code `.mcp.json` / `claude mcp add` snippet, example prompts ("why did our balance drop after run-17?"), links to `docs/architecture.md` and the agent skill, a "Design choices and accepted risks" section (D3: a single MCP profile is a builder choice the PRD permits; because authentication is out of scope per PRD §8, the §9 assumption that usage arrives only from the trusted runtime is not enforced; links to ADR 0002), and Phase 2 suggestions: authentication and tool profiles (revisit D3), free models plus access control (D15), effective-dated rates, unpriced-usage backfill (D6), and a balance snapshot when scale requires it.

## Verification
1. `npm test` passes: FR suites, the 25-event NFR suite and the MCP smoke test. `npm run scenario` exits 0, and `npm run inspect` opens with every tool and the server instructions visible.
2. `npm run seed`, then connect Claude Code to the MCP server and ask about the balance (957), what run-17 cost and why, and about an unknown account or execution; then have it correct evt-1 to 40 and check the statement shows 43, +3 with its reason, and balance 960.
3. The append-only guard test passes: no code path can update or delete a ledger row (D19). Direct edits to the file with another tool are not prevented; ADR 0003 records this.
4. The Mermaid diagrams in `docs/architecture.md` render in the VS Code / GitHub Markdown preview.
5. In a fresh Claude Code session, ask a question for each persona (Owner: "why did the balance drop?"; Operator: "fix evt-1 to 40, wrong rate"; Runtime: "report evt-2 twice") and check the skill is picked up and the agent follows its workflow.
6. Update CLAUDE.md with the real commands and architecture.
