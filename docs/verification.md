# Verifying the ledger

How to check that the server works, from the automated suites down to a real assistant session. Sections 1–3 are automated or near-automated and catch most regressions. Sections 4–8 are manual: they cover what the suites cannot, such as how the tools read to a client, how the process behaves, and how an assistant uses them.

There is no CI. A check counts only if you ran it.

Commands are given for macOS/Linux (bash) and Windows (PowerShell) where they differ. Run them from the repo root.

## 1. Prerequisites

| Check | Expected |
|---|---|
| `node --version` | 24.10 or later (`node:sqlite`'s `setAuthorizer` needs it) |
| `npm ci` | Installs with no errors |
| `package.json` | Every version is an exact pin, with no `^` or `~` |

## 2. Automated checks

```bash
npm run typecheck   # no errors
npm run build       # writes dist/mcp/server.js
npm test            # every suite passes
npm run scenario    # ends with "Scenario passed: every PRD journey matched." and exits 0
```

What each suite covers:

| Suite | Covers |
|---|---|
| `test/fr-01-grant.test.ts` … `test/fr-05-corrections.test.ts` | FR-01 to FR-05, using the PRD's examples verbatim |
| `test/nfr.test.ts` | Randomized events against a BigInt hand calculation, retries, statement SUM = balance |
| `test/append-only.test.ts` | No UPDATE, DELETE or REPLACE in source, the runtime statement checks, the SQLite authorizer, `node:sqlite` imported at runtime only by `src/db/connection.ts` |
| `test/limits.test.ts` | Every limit: the exact maximum accepted, one step past it rejected |
| `test/money.test.ts` | Parsing and formatting of decimal amounts |
| `test/explain.test.ts` | `explain_execution`: totals, corrections, paging |
| `test/mcp.test.ts` | The tools through the MCP SDK (in-memory transport) |
| `npm run scenario` | The PRD journeys through the real stdio server, as an assistant would call them, on a temporary ledger |

Check the exit code as well as the output: `echo $?` (bash) or `$LASTEXITCODE` (PowerShell) should be `0`.

## 3. Fresh clone

This catches anything that works only because of untracked local files.

```bash
# bash
git clone . ../amt-check && cd ../amt-check
npm ci && npm test && npm run scenario
# PowerShell
git clone . ..\amt-check; cd ..\amt-check
npm ci; if ($?) { npm test }; if ($?) { npm run scenario }
```

Then delete `../amt-check`.

## 4. Seed data and the ledger file

Use a throwaway ledger so `data/metering.db` stays as it is:

```bash
# bash
export METERING_DB=/tmp/amt-check.db
# PowerShell
$env:METERING_DB = "$env:TEMP\amt-check.db"
```

| Step | Expected |
|---|---|
| `npm run seed` | `acme balance: 957` |
| `npm run seed` again | Every step says "already seeded", "unchanged" or "already recorded"; balance still 957 |
| `npm run seed -- --correct` | `correct evt-1 to 40: recorded`, balance 960 |
| `npm run seed -- --correct` again | `already recorded`, balance still 960 |
| `data/metering.db` | Not modified (check its timestamp) |

Look at the raw rows (read-only):

```bash
node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1],{readOnly:true});console.table(d.prepare('SELECT seq, account_id, kind, amount_micro FROM entries ORDER BY seq').all())" "$METERING_DB"
```

In PowerShell, pass `"$env:METERING_DB"` as the last argument instead. Expected, in micro-tokens: `grant 1000000000`, `charge -43000000`, `correction 3000000`. The charge row keeps its original amount, and the correction is a separate row.

Afterwards, unset `METERING_DB` (`unset METERING_DB` or `Remove-Item Env:METERING_DB`) and delete the file.

## 5. The tools, by hand

`npm run inspect` connects the Inspector to the default ledger, `data/metering.db`. For a throwaway ledger, start the Inspector yourself and pass `METERING_DB` with `-e`:

```bash
# bash
npm run build
npx @modelcontextprotocol/inspector@2.18.0 -e METERING_DB=/tmp/amt-inspect.db node dist/mcp/server.js
# PowerShell
npm run build
npx @modelcontextprotocol/inspector@2.18.0 -e "METERING_DB=$env:TEMP\amt-inspect.db" node dist/mcp/server.js
```

Two ways that look like they should work, but don't:

- **Setting `METERING_DB` in your shell first.** The Inspector starts the server with only a fixed list of system variables (`PATH`, `APPDATA` and the like) plus the ones given with `-e`. Your shell's other variables never reach the server.
- **`npm run inspect -- -e …`.** npm appends the extra arguments after `dist/mcp/server.js`, so they go to the server, not to the Inspector.

Delete the file (and its `-wal`/`-shm` siblings) when done.

First, check the server itself:

- It lists 8 tools: `get_balance`, `get_statement`, `explain_execution`, `grant`, `correct`, `set_rate`, `list_rates` and `record_usage`. Each has an input schema and an output schema.
- The server instructions are shown, starting with "Agent metering: an append-only token ledger".

Then make these calls in order on the empty ledger. Every error result has `isError: true`. A domain error's text starts with its code. A call that fails the tool's input schema (a wrong type, or a number out of range) starts with `Input validation error` instead. A rejected call records nothing.

**Grants**

| # | Call | Expected |
|---|---|---|
| 1 | `grant` acme `"1000"`, reason `initial funding`, idempotency_id `fund-1` | `account_created: true`, balance 1000 |
| 2 | Same call again | `replayed: true`, balance still 1000 |
| 3 | Same idempotency_id, amount `"999"` | `CONFLICT` |
| 4 | `grant` account `amt`, amount `"0.000001"` | Accepted (the smallest amount); creates `amt` |
| 5 | Amount `"0.0000001"` | `INVALID_INPUT`: at most 6 decimal places |
| 6 | Amounts `"1e3"`, `"1,000"` | `INVALID_INPUT`: not a decimal number |
| 7 | Amounts `"0"`, `"-5"` | `INVALID_INPUT`: must be greater than 0 (reduce a grant with `correct`) |
| 8 | Amount `" 1"` | Accepted: surrounding whitespace is trimmed |
| 9 | Amounts `"1000000000"`, then `"1000000001"` | The first is accepted, the second is `INVALID_INPUT` (limit of 1,000,000,000 per entry) |

**Rates**

| # | Call | Expected |
|---|---|---|
| 10 | `set_rate` model-a, `"2"` in, `"6"` out | `model-a v1`, `previous: null` |
| 11 | Same call again | `unchanged: true`, no new version |
| 12 | Prices `"0.0001"`, `"1000.001"`, `"0"` | `INVALID_INPUT` (at most 3 decimals, 0.001 to 1,000) |

**Leaving out an optional field.** The Inspector's form sends an empty string (`""`) for an optional text field left blank. It doesn't leave the field out. The server rejects a blank name, so `list_rates` with the model box empty returns `INVALID_INPUT: model must not be empty`. To make the call with no model at all, use the Inspector's CLI mode against the same ledger:

```bash
npx @modelcontextprotocol/inspector@2.18.0 --cli -e METERING_DB=/tmp/amt-inspect.db --method tools/call --tool-name list_rates node dist/mcp/server.js
```

In PowerShell, write the `-e` argument as `"METERING_DB=$env:TEMP\amt-inspect.db"`. The CLI sends only the arguments you give it, set with `--tool-arg key=value` or `--tool-args-json '{…}'`. It exits with code 5 when the tool returns an error.

**Usage**

`evt-1` means: account `acme`, event_id `evt-1`, execution_id `run-17`, model `model-a`, input_tokens `12500`, output_tokens `3000`.

| # | Call | Expected |
|---|---|---|
| 13 | `record_usage` evt-1 | Cost 43 (input 25 + output 18), balance 957 |
| 14 | Same call again | `replayed: true`, balance still 957 |
| 15 | evt-1 with output_tokens `3001` | `CONFLICT` |
| 16 | event_id `evt-2`, model `model-z` | `NO_RATE` |
| 17 | event_id `evt-0`, execution_id `run-0`, 0 and 0 tokens | Accepted: a charge of 0, balance still 957 |
| 18 | input_tokens `1.5` | `Input validation error`: expected an integer |
| 19 | account `nobody` | `ACCOUNT_NOT_FOUND` |

**A rate change**

| # | Call | Expected |
|---|---|---|
| 20 | `set_rate` model-a, `"3"` in, `"9"` out | `model-a v2`, replacing v1 |
| 21 | `list_rates` with model `model-a` | `scope: history`, versions v1 and v2 |
| 22 | `list_rates` with no model (see "Leaving out an optional field" above) | `scope: current`, model-a v2 only |
| 23 | `record_usage` event_id `evt-3`, execution_id `run-18`, same tokens | Cost 64.5 (37.5 + 27) at rate v2, balance 892.5 |
| 24 | `explain_execution` acme `run-17` | Still 43, at rate v1 (existing charges keep their rate) |
| 25 | `explain_execution` acme `RUN-17` | `ENTRY_NOT_FOUND` (execution IDs are case-sensitive) |

**Corrections**

| # | Call | Expected |
|---|---|---|
| 26 | `correct` acme, event_id `evt-1`, target `"40"`, reason `wrong rate applied`, idempotency_id `fix-1` | A +3 correction, evt-1 goes from 43 to 40, balance 895.5 |
| 27 | Same call again | `replayed: true`, balance still 895.5 |
| 28 | Same idempotency_id, target `"41"` | `CONFLICT` |
| 29 | `correct` evt-1, target `"43"`, reason `actually right` | A −3 correction, 40 → 43, balance 892.5; it corrects the original charge, not the earlier correction |
| 30 | `correct` with entry_seq set to the +3 correction's seq (from `get_statement`) | `CANNOT_CORRECT_CORRECTION` |
| 31 | `correct` with entry_seq set to acme's grant, target `"900"`, a reason | A −100 correction, the grant goes 1000 → 900, balance 792.5 |
| 32 | event_id `evt-404` | `ENTRY_NOT_FOUND` |
| 33 | Reason `"   "` | `INVALID_INPUT`: reason must not be blank |
| 34 | Neither entry_seq nor event_id | `INVALID_INPUT` |
| 35 | `explain_execution` acme `run-17` | Effective cost 43, with both corrections listed with their reasons |

Correcting an entry to the amount it already has is not rejected: it records a correction of 0.

**Statement and paging**

| # | Call | Expected |
|---|---|---|
| 36 | `get_statement` acme | Entries oldest first: the grant, the charges, then the corrections, each with `balance_after`. The last `balance_after` equals `balance`, and both equal `get_balance` |
| 37 | Look at the `seq` values | They can skip numbers: seq is shared by every account, so the `amt` grants used some |
| 38 | `limit: 2`, then `limit: 2, offset: 2` | `has_more: true`, `next_offset: 2`, then the next two entries, with `balance_after` continuing from page 1 |
| 39 | `limit: 0` or `limit: 101` | `Input validation error` (1 to 100) |

**Overdraft and per-account IDs**

| # | Call | Expected |
|---|---|---|
| 40 | `grant` globex `"10"` | Creates globex, balance 10 |
| 41 | `record_usage` evt-1 on globex (same event_id as acme's) | Accepted: event IDs are per account. Cost 64.5 at v2, balance −54.5, `overdrawn: true` |
| 42 | `get_balance` globex | −54.5, `overdrawn: true` |

The limits on IDs (128 characters) and reasons (500 characters), and the page bounds, are covered from both sides by `test/limits.test.ts`.

## 6. Process behaviour

Run these against `npm run build` output and a throwaway `METERING_DB`.

| Check | Command | Expected |
|---|---|---|
| Nothing but protocol on stdout | bash: `LOG_LEVEL=debug node dist/mcp/server.js < /dev/null 2>/dev/null \| wc -c` | `0` |
| | PowerShell: `$env:LOG_LEVEL='debug'; cmd /c "node dist/mcp/server.js < NUL 2> NUL" \| Measure-Object -Character` | `Characters : 0` |
| Logs go to stderr | bash: `node dist/mcp/server.js < /dev/null` | Four JSON lines: `database opened`, `mcp server listening on stdio`, `shutting down` (reason `stdin closed`), `database closed`; exit 0 |
| Silent logging | Same with `LOG_LEVEL=silent` | No output at all |
| Ctrl+C | Start `node dist/mcp/server.js`, press Ctrl+C | `shutting down` (reason `SIGINT`), `database closed`, no stack trace |
| Reopen | Start it again on the same file | Opens with no errors; the data is unchanged |

In PowerShell 5.1, don't redirect the server's stderr with `2>`. PowerShell wraps each log line in a `NativeCommandError`, which looks like a failure but isn't. Use `cmd /c` as shown above.

## 7. With Claude Code

```bash
npm run build
claude mcp add agent-metering -e METERING_DB=/absolute/path/to/demo.db -- node /absolute/path/to/agent-metering-test/dist/mcp/server.js
```

Seed that file first (section 4) or let Claude fund the account. Then:

| Check | Expected |
|---|---|
| `/mcp` | `agent-metering` connected, 8 tools |
| "What's the balance on acme?" | 957 |
| "Why did our balance drop after run-17?" | 43: evt-1 on model-a, 12,500 input tokens → 25 plus 3,000 output tokens → 18 |
| "What did run-99 cost?" | There is no such execution |
| "evt-1 should have cost 40, wrong rate applied. Fix it." | A +3 correction with that reason, balance 960 |
| "Fund globex with 500" | A `grant` with a reason; reports that the account was created |
| "Price model-b at 1 in, 4 out" | A `set_rate`, reported as a new model |
| "Record this usage event" twice, same payload | The second is reported as already recorded, not charged again |
| A request that fails (an unknown account, an unpriced model) | Claude explains the error in plain language and doesn't blindly retry a `CONFLICT` |

In this repo, Claude Code also loads the [agent-metering skill](../.claude/skills/agent-metering/SKILL.md). Check that its workflows match what Claude actually does for each persona.

Remove the server when done: `claude mcp remove agent-metering`.

## 8. Static checks and review

Each of these should print nothing:

```bash
git grep -niE "UPDATE +[a-z_]+ +SET|DELETE +FROM|INSERT +OR +REPLACE|REPLACE +INTO|DO +UPDATE|CREATE +TRIGGER" -- src
git grep -n "node:sqlite" -- src ':!src/db'
git grep -n "db/connection" -- src ':!src/db'
git grep -nE "console\.(log|info)|process\.stdout" -- src
git grep -nE "(amount|cost|balance|price)[A-Za-z]*\s*:\s*number" -- src
git grep -n "as any" -- test
git grep -nE '"[\^~][0-9]' -- package.json
```

Inside `src/db/`, a type-only `import type … from 'node:sqlite'` is allowed (`src/db/rows.ts`). `test/append-only.test.ts` checks that only `src/db/connection.ts` imports it at runtime.

Then review the diff against the project checklist: `/code-review` or the `code-reviewer` agent. CLAUDE.md lists the project-specific 🔴 rules: floats for amounts, UPDATE/DELETE/REPLACE, triggers, `node:sqlite` outside `src/db/connection.ts`, and stdout writes from the server.

## 9. Docs

Check these by hand:

- Every Mermaid diagram in [architecture.md](architecture.md) renders (VS Code Markdown preview or GitHub).
- Every link in the README, CLAUDE.md, the glossary and the ADRs resolves.
- The README's tool table and error codes match `tools/list` in the Inspector.
- The commands in the README and CLAUDE.md exist in `package.json`.
- Code, messages and docs use the terms in [GLOSSARY.md](../GLOSSARY.md).
