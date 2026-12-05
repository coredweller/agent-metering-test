/**
 * Server instructions, sent in the initialize result to every MCP client. Only the rules an
 * agent cannot guess from the tool schemas; the per-persona workflows live in the agent skill.
 */
export const INSTRUCTIONS = `Agent metering: an append-only token ledger. Accounts hold tokens; usage events are charged against them.
- Amounts and prices are decimal token strings ("1000", "12.5"), exact to 6 decimals (prices: 3 decimals per 1,000 model tokens). Never use or compute with floats.
- Every call names the account (account_id). IDs are case-sensitive; event and execution IDs belong to their account.
- The first grant to an account creates it. Nothing is ever edited or deleted: mistakes are fixed with correct.
- record_usage is idempotent per (account_id, event_id): retrying the identical payload is safe. The same event_id with any different field is a CONFLICT.
- grant and correct accept an idempotency_id: send one so a retry cannot record twice.
- correct takes the TARGET amount the original entry should have (not a difference) and always points at the original grant or charge, never at a correction. 0 voids it.
- A balance can go negative: it is reported as overdrawn and usage is still recorded.
Errors are isError results starting with a code:
- ACCOUNT_NOT_FOUND / ENTRY_NOT_FOUND: say plainly it does not exist; check the ID or read get_statement.
- NO_RATE: nothing recorded; the Platform Operator must set_rate, then retry the identical call.
- CONFLICT: the ID was used for a different request; do not retry.
- INVALID_INPUT: fix the named field. CANNOT_CORRECT_CORRECTION: correct the original entry instead.
Personas (guidance only, not enforced): Account Owner reads (get_balance, explain_execution, get_statement); Platform Operator funds and fixes (grant, set_rate, correct, list_rates); Agent Runtime reports usage (record_usage).`;
