# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**agent-metering-test**: an append-only token ledger for AI agent usage (grants, rates, charges, corrections), reached by AI assistants over MCP. Node.js ≥ 22.13, TypeScript, `@modelcontextprotocol/sdk` (stdio transport), `node:sqlite`, Zod, Vitest.

`PLAN.md` is the source of truth for scope, decisions (D1–D17) and architecture; the PRD is the source of truth for requirements. Code has not been written yet. The commands and layout below are the planned ones; update this file once they exist.

## Commands

```bash
npm install
npm run build          # Compile src/ to dist/
npm run typecheck      # tsc --noEmit
npm test               # Vitest, all tests
npm run seed           # Load the PRD scenario (acme, model-a, evt-1/run-17)
npm run scenario       # Replay the PRD journeys through the real MCP server; exits non-zero on a mismatch
npm run inspect        # MCP Inspector (browser UI) against the server

# Run a single test file
npx vitest run test/<file>.test.ts
```

## Architecture

Strict layering: **MCP server → core → db**. Each layer imports only inward.

```
src/
  mcp/server.ts           # stdio MCP server: one tool per core operation, server `instructions`, DomainError → isError result
  core/                   # Pure domain operations, one transaction each: grant, setRate, recordUsage, correct,
                          #   getBalance, getStatement, explainExecution, listRates. No MCP imports
  core/money.ts           # Decimal string ⇄ micro-token BigInt. The only place amounts are parsed or formatted
  db.ts                   # node:sqlite open/close, schema, SELECT/INSERT-only queries; integers read as BigInt
scripts/
  seed.ts                 # PRD seed data
  scenario.ts             # MCP client over stdio replaying the PRD journeys
docs/
  adr/                    # ADRs 0001–0003
  architecture.md         # Mermaid: architecture, ER model, API journey sequences
.claude/skills/agent-metering/SKILL.md  # How agents (Owner, Operator, Runtime) use this server
```

### Key Patterns

**Errors are thrown, not returned.** Core operations throw a typed `DomainError` (`ACCOUNT_NOT_FOUND`, `NO_RATE`, `CONFLICT`, `INVALID_INPUT`, `ENTRY_NOT_FOUND`, `CANNOT_CORRECT_CORRECTION`) with a human-readable message. `src/mcp/server.ts` is the only place a `DomainError` becomes an MCP result (`isError: true` plus the message). Validation happens before any write; a rejected call records nothing.

**Zod at the MCP boundary.** Each tool declares a Zod input schema (and output schema for `structuredContent`). The SDK publishes them as JSON Schema via `tools/list`. There is no OpenAPI spec and no HTTP layer.

**Exact money.** Amounts are integer micro-tokens held as `bigint` (1 token = 1,000,000). Never use `number` or floats for amounts or charges. Charges are computed as `tokens × rate_micro_per_1k / 1000`, input and output separately.

**Append-only ledger, enforced in code, no triggers (D19).** Nothing is updated or deleted, in any table. **Never add database triggers.** `src/db.ts` is the only module that imports `node:sqlite`; `Db` is an opaque handle, and `db.ts` exposes only SELECTs and plain INSERTs (no UPDATE, DELETE, `INSERT OR REPLACE` or `ON CONFLICT DO UPDATE`; `ON CONFLICT DO NOTHING` is allowed). A guard test enforces this. Balance is `SUM(entries.amount_micro)`, never stored. Corrections record the difference to a target amount and always point at the original entry; core computes and checks derived amounts.

**DB handle flows inward.** Core operations take the database handle as a parameter and never open their own. The entry point opens the database, passes it in, and closes it on shutdown (idempotent close).

**stdout is the MCP protocol channel.** Never write to stdout from the server. All logging goes to stderr through one shared logger.

**Branded IDs.** For example, `type AccountId = string & { readonly _brand: 'AccountId' }`. IDs are scoped per account (D10).

### TypeScript Config

Strict mode plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noImplicitOverride`. ESM with NodeNext resolution, so every relative import uses a `.js` extension. Dependencies use exact pins (`.npmrc` sets `save-exact=true`), so never add `^` or `~`.

## Tests

Vitest. One suite per FR (FR-01 to FR-05) using the PRD's examples verbatim, an NFR suite (randomized events against a BigInt hand calculation, retries, statement SUM = balance), and an MCP smoke test through the SDK's in-memory transport. Each test uses a fresh temp database. Every rejection path asserts that nothing was recorded. Use `it.each` for boundary values. Never use `as any` in tests.

## Skills

Skills in `.claude/skills/` (copied from ClaudeCore) and how far to follow each one here:

- **`typescript-api`**: use it **only for code standards, error handling and tests**. Read its `reference/code-standards.md` before writing code. Ignore its stack: no Fastify, Drizzle, `pg`/Postgres, HTTP routes, health probes or env-config server setup. The stack is MCP stdio and `node:sqlite`, per PLAN.md.
- **`database-schema-designer`**: use it for normalization, constraints and indexing only. The database is SQLite through `node:sqlite`, not Postgres; skip its Postgres checklist, Postgres/Firebase MCP sources, NoSQL guidance and migration tooling. Where it conflicts with PLAN.md, PLAN.md wins:
  - money is integer micro-tokens (`INTEGER`), not `DECIMAL`/`FLOAT` (D9)
  - every table is append-only: no `updated_at`, no soft delete, no UPDATE/DELETE, enforced in code; **no triggers** (D19)
  - `entries.seq` is `INTEGER PRIMARY KEY AUTOINCREMENT` (statement order, D17); no UUID keys
  - shared `entries` table plus one table per kind (D18); don't store values derivable from other columns
  - the schema is created in `db.ts` at startup; no reversible migration files
- **`architecture-design`**: use it for Mermaid diagrams and ADRs. Diagrams go in `docs/architecture.md` and ADRs in `docs/adr/`. Skip its API-contract delegation to `openapi-spec-generation` (MCP tools publish their own schemas) and its Docker deployment topologies.
- **`mcp-builder`**: use the TypeScript SDK guidance with the stdio transport. Skip the Python, streamable-HTTP, multi-tenant and production-deployment references.
- **`code-reviewer`** (skill, plus the read-only agent in `.claude/agents/code-reviewer.md`, which preloads it): use it to review diffs against `reference/code-review-checklist.md` and its Output Contract. Read its Architecture rules with this mapping: handler = `src/mcp/server.ts`, service = `src/core/`, repository = `src/db.ts`. `repository-owns-connection` is the "DB handle flows inward" rule. Skip the **HTTP Status** and **API Spec** sections (no HTTP layer, no OpenAPI spec) and the `accessibility`/`unnecessary-rerenders` rules (no UI). Add these project rules: any `number`/float used for an amount is 🔴, as is any UPDATE/DELETE/REPLACE on any table, any database trigger, any `node:sqlite` import outside `src/db.ts`, and any write to stdout from the server.
