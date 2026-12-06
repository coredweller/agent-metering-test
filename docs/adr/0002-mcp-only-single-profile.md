---
status: accepted
---

# MCP over stdio only, with a single tool profile

The ledger is reached only through an MCP server on stdio. There is no HTTP API and no OpenAPI spec: each tool publishes its own JSON Schema through `tools/list`. Every client sees **every** tool, so the Account Owner's assistant can also call `grant`, `set_rate`, `correct` and `record_usage`. We chose this because the PRD's users are AI assistants, authentication is out of scope (PRD §8), and without authentication any separation into profiles could not be enforced anyway. Giving clients different tool lists would only look like access control.

## Considered options

- **HTTP ingest for the runtime plus MCP for assistants**: rejected for this build. A second interface means a second contract and set of tests, and with no authentication it would be no harder to misuse than MCP.
- **Three MCP profiles** (Owner, Operator, Runtime), each started with its own tool list: rejected. Anyone who can start the server can pick any profile, so it would add configuration without adding protection.

## Accepted risk

PRD §9 assumes usage arrives only from the trusted Agent Runtime. That assumption is **not enforced**: any connected assistant can record usage, grant tokens or correct entries. The persona boundaries live in tool descriptions, the server `instructions` and the agent skill as guidance only. Every write is still an append-only entry with its own reason or event ID, so misuse is visible on the statement and can be corrected (ADR 0003). It cannot be prevented.

## Consequences

- Phase 2 should add authentication and per-identity tool profiles together, at which point this ADR is superseded.
- stdout is the protocol channel: the server never writes to it, and all logging goes to stderr.
