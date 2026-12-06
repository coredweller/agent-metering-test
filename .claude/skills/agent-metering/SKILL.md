---
name: agent-metering
description: Workflows for the agent-metering MCP server's token ledger. Use when asked about an account's balance, what an execution or run cost and why the balance dropped, when funding an account, setting or changing a model rate, correcting a wrong charge or grant, or reporting agent usage events.
---

# Agent metering

The `agent-metering` MCP server is an append-only token ledger. Its server instructions carry the rules: exact decimal strings, idempotency, target-amount corrections and what each error code means. Follow them. This skill adds the workflow for each persona. Words in **bold** are defined in [GLOSSARY.md](../../../GLOSSARY.md).

Pick the workflow by what the user is asking:

| The user asks… | Persona | Workflow |
|---|---|---|
| a balance, a cost, "why did it drop?" | Account Owner | [Explain](#account-owner-explain) |
| to fund, price, or fix something | Platform Operator | [Change](#platform-operator-change) |
| to report usage from an agent run | Agent Runtime | [Report](#agent-runtime-report) |

## Account Owner: explain

1. **Balance**: call `get_balance`. If `overdrawn` is true, say the account is **overdrawn** by the amount below zero.
2. **"What did run-X cost?" / "Why did the balance drop?"**: call `explain_execution` for that execution. If the user names no execution, call `get_statement` and find the charges behind the drop.
3. Answer with the events behind the number: for each **charge**, give the event ID, model, **rate version**, input and output **model tokens**, and the input and output cost. If there are **corrections**, give the original cost, each correction with its reason, and the **execution cost** after them.
4. On `ACCOUNT_NOT_FOUND` or `ENTRY_NOT_FOUND`, tell the user plainly that the account or execution does not exist, and name the exact ID you looked up (IDs are case-sensitive).

Done when every number in your answer can be traced to an entry the tools returned.

## Platform Operator: change

Every write takes an `idempotency_id` you make up once per intended change (for example `fund-acme-2026-12`) and reuse on any retry of that change.

- **Fund an account**: `grant` with the amount, a reason and an `idempotency_id`. The first grant to a new account ID creates the account, so confirm a new ID with the user before granting to it: a typo creates a new account.
- **Set or change a price**: check `list_rates` for the current rate, then `set_rate`. Tell the user that existing charges keep the rate version they were priced at, and only usage recorded from now on uses the new rate.
- **Fix a mistake**:
  1. `get_statement` to find the original grant or charge (its `seq`, or its `event_id` for a charge) and its current **effective amount**.
  2. Work out the **target amount**: what that entry should amount to in total, not the difference. "evt-1 should have cost 40" → target `"40"`. "Refund evt-1" → target `"0"`.
  3. `correct` the original entry with the target, the user's reason and an `idempotency_id`.
  4. `get_statement` again and report the new correction line, its reason and the new balance.

Done when a re-read statement shows the change and the balance you expected.

## Agent Runtime: report

1. Give each usage event an `event_id` that is stable across retries (from the runtime's own event, not generated per attempt), plus the `execution_id` of the run it belongs to.
2. `record_usage` once per event. On a timeout or dropped connection, resend the **identical** payload: a `replayed: true` result means it was already recorded, and nothing was charged twice.
3. `NO_RATE`: nothing was recorded. Hold the event, ask the Platform Operator to `set_rate` for that model, then resend the identical payload.
4. `CONFLICT`: the event ID was already used with a different payload. Stop and report it as a bug in the runtime.

Done when every event has a recorded or replayed result.

## Persona boundaries

Every connected assistant sees every tool, so these personas are guidance, not access control ([ADR 0002](../../../docs/adr/0002-mcp-only-single-profile.md)). Use the write tools (`grant`, `set_rate`, `correct`, `record_usage`) when the user asks for that change, and confirm amounts and IDs before writing: the ledger keeps every entry for good, and the only way to undo one is another correction.
