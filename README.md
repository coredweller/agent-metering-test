# agent-metering-test

An append-only token ledger for AI agent usage (grants, rates, charges and corrections) that AI assistants reach over MCP (stdio). Built with Node.js, TypeScript and SQLite (`node:sqlite`, so there are no native dependencies).

It answers the questions the three PRD personas ask:

- **Account Owner**: "What's our balance?" "Why did it drop after run-17?"
- **Platform Operator**: fund an account, price a model, correct a wrong charge
- **Agent Runtime**: report each usage event once, retrying safely

## Quick start

Requires Node.js ≥ 24.10, on macOS, Linux or Windows. The npm commands below are the same everywhere; on Windows they work in PowerShell, Command Prompt or Git Bash.

```bash
npm install
npm run seed     # the PRD scenario: acme funded with 1,000; model-a at 2/6; evt-1 on run-17 → balance 957
npm test         # FR-01–FR-05 suites, NFR suite, append-only guard, MCP smoke test
```

Then try it out:

```bash
npm run scenario   # replays the PRD journeys through the real MCP server on a fresh ledger; exits 1 on any mismatch
npm run inspect    # MCP Inspector in the browser: every tool, its schema, the server instructions
```

`npm run seed -- --correct` also corrects evt-1 to 40 (balance 960). Seeding is idempotent, so running it again records nothing new.

## Connect Claude Code

Build once, then register the server. Use the absolute path to your clone:

```bash
npm run build
claude mcp add agent-metering -- node /absolute/path/to/agent-metering-test/dist/mcp/server.js
```

Or, as a project-scoped `.mcp.json`:

```json
{
  "mcpServers": {
    "agent-metering": {
      "command": "node",
      "args": ["/absolute/path/to/agent-metering-test/dist/mcp/server.js"]
    }
  }
}
```

**On Windows**, use the full path with a drive letter. On the command line, either slash works:

```powershell
claude mcp add agent-metering -- node C:/Users/you/agent-metering-test/dist/mcp/server.js
```

In `.mcp.json`, write the path with forward slashes (`"C:/Users/you/agent-metering-test/dist/mcp/server.js"`) or doubled backslashes (`"C:\\Users\\you\\..."`). A single backslash is invalid JSON. Because the command is `node` itself, it needs no `cmd /c` wrapper (that is only for `npx`/`npm` commands).

The ledger is `data/metering.db` in the repo (the same file `npm run seed` writes to). Set `METERING_DB` to use another file (macOS/Linux: `METERING_DB=/tmp/test.db npm run seed`; PowerShell: `$env:METERING_DB = 'C:/temp/test.db'; npm run seed`), and `LOG_LEVEL` (`debug`, `info`, `warn`, `error` or `silent`) to change the logging, which goes to stderr.

Example prompts, once seeded:

- "What's the balance on acme?" → 957
- "Why did our balance drop after run-17?" → 43: evt-1 on model-a, 12,500 input tokens → 25 plus 3,000 output tokens → 18
- "What did run-99 cost?" → there is no such execution
- "evt-1 should have cost 40, wrong rate applied. Fix it." → a +3 correction with that reason, balance 960

In this repo, Claude Code also loads the [agent-metering skill](.claude/skills/agent-metering/SKILL.md), which gives each persona a step-by-step workflow.

## Tools

| Tool | Persona | What it does |
|---|---|---|
| `get_balance` | Owner | Balance, and whether the account is overdrawn |
| `explain_execution` | Owner | An execution's cost, with each event, its rate version and any corrections (events paged; totals cover the whole execution) |
| `get_statement` | Owner, Operator | Entries in recording order with the balance after each, paged |
| `grant` | Operator | Adds tokens; the first grant creates the account |
| `set_rate` | Operator | Sets a model's price per 1,000 input and output model tokens, as a new rate version |
| `list_rates` | Operator | Current rates, or one model's history |
| `correct` | Operator | Sets an earlier grant or charge to a target amount, with a reason |
| `record_usage` | Runtime | Charges one usage event at the model's current rate; idempotent per event ID |

Amounts are exact decimal strings in tokens (up to 6 decimals). Errors come back as `isError` results that start with a code (`ACCOUNT_NOT_FOUND`, `NO_RATE`, `CONFLICT`, `INVALID_INPUT`, `ENTRY_NOT_FOUND`, `CANNOT_CORRECT_CORRECTION`), and a rejected call records nothing.

## Docs

- [Architecture](docs/architecture.md): system flowchart, ER model and a sequence diagram for each PRD journey
- [Verification](docs/verification.md): every way to check it works, from the test suites to a live Claude Code session
- [Glossary](GLOSSARY.md): the ledger's language
- ADRs: [0001 exact integer micro-tokens](docs/adr/0001-exact-integer-micro-tokens.md) · [0002 MCP only, single profile](docs/adr/0002-mcp-only-single-profile.md) · [0003 append-only ledger and target corrections](docs/adr/0003-append-only-ledger-target-corrections.md)
- [PLAN.md](PLAN.md): scope and the decisions (D1–D19) settled before the build

## Design choices and accepted risks

- **One MCP profile for everyone.** Every connected client sees every tool. The PRD permits this as a builder's choice, and without authentication separate profiles could not be enforced anyway. Authentication is out of scope (PRD §8), so the PRD §9 assumption that usage arrives only from the trusted runtime is **not enforced**: any connected assistant could record usage, grant or correct. Every such write is a visible, attributable ledger entry. See [ADR 0002](docs/adr/0002-mcp-only-single-profile.md).
- **Append-only, enforced in code.** No code path can update or delete a row: the database layer refuses any statement but a read or an insert (and so does SQLite itself, through an authorizer), and a guard test keeps it that way. Someone editing the SQLite file directly with another tool is not prevented ([ADR 0003](docs/adr/0003-append-only-ledger-target-corrections.md)).
- **Negative balances are allowed.** Usage is always recorded, and the account is reported as overdrawn.
- **No rate, no charge.** Usage on an unpriced model is rejected and the runtime retries once a rate is set.

## Phase 2 suggestions

- Authentication and per-identity tool profiles (revisits ADR 0002)
- Free (zero-priced) models, which need access control first (D15)
- Effective-dated rates (a price that starts at a given time, not when it is set)
- Backfilling usage that was rejected for having no rate (D6)
- A balance snapshot, kept as its own append-only table, once accounts grow large enough that `SUM` becomes slow
