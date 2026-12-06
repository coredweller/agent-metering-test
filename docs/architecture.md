# Architecture

How the ledger is built and how each persona's assistant uses it. Terms follow [GLOSSARY.md](../GLOSSARY.md); the decisions behind the shape are in the [ADRs](adr/).

- [System architecture](#system-architecture)
- [Domain model](#domain-model)
- [API journeys](#api-journeys)

## System architecture

Three layers, each importing only inward: **MCP → core → db**. The MCP layer turns tool calls into core operations and a `DomainError` into an `isError` result. Core validates, computes amounts exactly and runs each operation in one transaction. The db layer is the only code that touches SQLite, and it exposes only SELECTs and plain INSERTs ([ADR 0003](adr/0003-append-only-ledger-target-corrections.md)). Every client sees every tool ([ADR 0002](adr/0002-mcp-only-single-profile.md)).

```mermaid
flowchart TB
  subgraph personas["Personas"]
    owner["Account Owner"]
    operator["Platform Operator"]
    runtime["Agent Runtime"]
  end

  owner --> ownerAI["Owner's AI assistant"]
  operator --> opAI["Operator's AI assistant"]
  runtime --> runtimeClient["Runtime MCP client"]

  ownerAI -- "MCP over stdio" --> server
  opAI -- "MCP over stdio" --> server
  runtimeClient -- "MCP over stdio" --> server

  subgraph mcp["src/mcp: protocol layer"]
    server["server.ts<br/>stdio entry point, opens and closes the Db"]
    create["create-server.ts<br/>server info and instructions"]
    tools["tools/*.ts: 8 tools<br/>grant, correct, set_rate, list_rates,<br/>record_usage, get_balance, get_statement, explain_execution<br/>Zod input and output schemas, DomainError → isError"]
    server --> create --> tools
  end

  subgraph core["src/core: domain operations, one transaction each"]
    ops["grant · setRate · listRates · recordUsage · correct<br/>getBalance · getStatement · explainExecution"]
    money["money.ts<br/>decimal string ⇄ micro-token bigint"]
    errors["errors.ts<br/>DomainError codes"]
    ops --> money
    ops --> errors
  end

  subgraph db["src/db: persistence, SELECT and INSERT only"]
    index["index.ts: the public surface"]
    conn["connection.ts<br/>the only node:sqlite import"]
    index --> conn
  end

  tools --> ops
  ops --> index
  conn --> sqlite[("SQLite file, WAL<br/>accounts · rates · entries<br/>grants · charges · corrections · idempotency_keys")]

  logs["logger.ts → stderr only<br/>stdout is the protocol channel"]
  server -.-> logs
```

## Domain model

There is one shared `entries` row per ledger entry, plus exactly one detail row in the table for its kind. Balance is `SUM(entries.amount_micro)` per account. Amounts are integer micro-tokens ([ADR 0001](adr/0001-exact-integer-micro-tokens.md)).

```mermaid
erDiagram
  accounts ||--o{ entries : "holds"
  entries ||--o| grants : "kind = grant"
  entries ||--o| charges : "kind = charge"
  entries ||--o| corrections : "kind = correction"
  rates ||--o{ charges : "priced at (rate version)"
  entries ||--o{ corrections : "corrected by (original grant or charge)"
  entries ||--o| idempotency_keys : "retried by"

  accounts {
    TEXT id PK "case-sensitive, created by the first grant"
    TEXT created_at
  }
  rates {
    INTEGER id PK "the rate version"
    TEXT model "latest id per model is current"
    INTEGER input_micro_per_1k "> 0, multiple of 1000"
    INTEGER output_micro_per_1k "> 0, multiple of 1000"
    TEXT created_at
  }
  entries {
    INTEGER seq PK "AUTOINCREMENT, statement order"
    TEXT account_id FK
    TEXT kind "grant, charge or correction"
    INTEGER amount_micro "signed; grant > 0, charge <= 0"
    TEXT created_at
  }
  grants {
    INTEGER seq PK, FK
    TEXT reason "optional"
  }
  charges {
    INTEGER seq PK, FK
    TEXT event_id UK "unique per account"
    TEXT execution_id
    INTEGER rate_id FK
    INTEGER input_tokens
    INTEGER output_tokens
  }
  corrections {
    INTEGER seq PK, FK
    INTEGER corrects_seq FK "the original, never a correction"
    TEXT corrects_kind "grant or charge"
    INTEGER target_micro ">= 0; 0 voids"
    TEXT reason
  }
  idempotency_keys {
    TEXT account_id PK
    TEXT idempotency_id PK
    INTEGER seq FK, UK "a grant or correction"
  }
```

Each kind table and `idempotency_keys` also carries `account_id` and `kind`, so that the composite foreign key `(seq, account_id, kind) → entries` can prove the detail row belongs to an entry of the same account and kind. Those columns are left out above for readability.

## API journeys

### 1. Operator: the first grant creates the account (UC-01, FR-01, D16)

```mermaid
sequenceDiagram
  actor Op as Platform Operator
  participant AI as Operator's assistant
  participant S as MCP server
  participant C as core.grant
  participant D as db

  Op->>AI: "Fund acme with 1,000 tokens"
  AI->>S: grant {account_id: "acme", amount: "1000", idempotency_id: "fund-acme-1"}
  S->>C: grant(db, input)
  C->>C: validate: amount > 0, account ID trimmed
  C->>D: BEGIN IMMEDIATE
  C->>D: INSERT account ON CONFLICT DO NOTHING
  C->>D: INSERT entry +1000, grant, idempotency key
  C->>D: COMMIT
  C-->>S: account_created = true, balance 1000
  S-->>AI: "Created the account and recorded #1 grant +1000. Balance: 1000."

  alt amount "0" to a new account
    AI->>S: grant {account_id: "new-co", amount: "0"}
    S-->>AI: isError: INVALID_INPUT, nothing recorded and no account created
  else same idempotency_id and payload again
    AI->>S: grant {... "fund-acme-1"}
    S-->>AI: replayed = true, balance still 1000
  end
```

### 2. Operator: set the rate, then change it (FR-02, D5)

```mermaid
sequenceDiagram
  actor Op as Platform Operator
  participant AI as Operator's assistant
  participant S as MCP server
  participant D as db

  Op->>AI: "Price model-a at 2 in, 6 out per 1,000"
  AI->>S: set_rate {model: "model-a", input_price_per_1k: "2", output_price_per_1k: "6"}
  S->>D: INSERT rate (version 1)
  S-->>AI: "Set model-a v1: 2 in / 6 out per 1,000 model tokens."

  Note over S,D: evt-1 is recorded and charged at version 1

  Op->>AI: "Raise model-a input to 3"
  AI->>S: set_rate {model: "model-a", input_price_per_1k: "3", output_price_per_1k: "6"}
  S->>D: INSERT rate (version 2). Version 1 is kept
  S-->>AI: rate v2, previous v1
  Note over S,D: evt-1 still points at version 1 and its charge is unchanged.<br/>Only usage first recorded from now on is priced at version 2.
```

### 3. Runtime: record usage (FR-03, D6, D7)

```mermaid
sequenceDiagram
  participant R as Agent Runtime
  participant S as MCP server
  participant C as core.recordUsage
  participant D as db

  R->>S: record_usage {account_id: "acme", event_id: "evt-1", execution_id: "run-17",<br/>model: "model-a", input_tokens: 12500, output_tokens: 3000}
  S->>C: recordUsage(db, input)
  C->>D: BEGIN IMMEDIATE, find charge (acme, evt-1)

  alt new event
    C->>D: current rate of model-a = v1 (2 / 6)
    C->>C: 12,500 × 2 / 1,000 = 25, 3,000 × 6 / 1,000 = 18, total 43
    C->>D: INSERT entry -43 and charge (rate v1), COMMIT
    S-->>R: cost 43 (25 + 18), balance 957
  else identical retry (same event ID and payload)
    C->>C: stored payload matches, nothing written
    S-->>R: replayed = true, cost 43, balance 957
  else same event ID, different payload
    S-->>R: isError: CONFLICT, nothing recorded. A bug: do not retry
  else model has no rate
    S-->>R: isError: NO_RATE, nothing recorded. Retry once the Operator sets a rate
  end
```

### 4. Owner: "why did our balance drop after run-17?" (FR-06)

```mermaid
sequenceDiagram
  actor Own as Account Owner
  participant AI as Owner's assistant
  participant S as MCP server
  participant D as db

  Own->>AI: "Why did our balance drop after run-17?"
  AI->>S: explain_execution {account_id: "acme", execution_id: "run-17"}
  S->>D: charges of (acme, run-17), their rate versions and corrections
  S-->>AI: effective cost 43: evt-1, model-a v1, 12,500 in → 25, 3,000 out → 18
  AI->>S: get_balance {account_id: "acme"}
  S-->>AI: balance 957, not overdrawn
  AI-->>Own: "run-17 cost 43 tokens: one event on model-a ... balance is now 957."

  alt unknown execution
    AI->>S: explain_execution {account_id: "acme", execution_id: "run-99"}
    S-->>AI: isError: ENTRY_NOT_FOUND
    AI-->>Own: "No usage has been recorded for run-99 on acme."
  else unknown account
    AI->>S: get_balance {account_id: "globex"}
    S-->>AI: isError: ACCOUNT_NOT_FOUND
    AI-->>Own: "There is no account called globex."
  end
```

### 5. Operator: correct evt-1 to 40 (FR-05, D8)

```mermaid
sequenceDiagram
  actor Op as Platform Operator
  participant AI as Operator's assistant
  participant S as MCP server
  participant C as core.correct
  participant D as db

  Op->>AI: "evt-1 should have cost 40, wrong rate applied"
  AI->>S: get_statement {account_id: "acme"}
  S-->>AI: #1 grant +1000, #2 charge -43 (evt-1), balance 957
  AI->>S: correct {account_id: "acme", event_id: "evt-1", target_amount: "40",<br/>reason: "wrong rate applied", idempotency_id: "fix-evt-1"}
  S->>C: correct(db, input)
  C->>D: BEGIN IMMEDIATE, original #2 effective amount = 43
  C->>C: difference = 43 - 40, so +3 back to the account
  C->>D: INSERT entry +3, correction (corrects #2, target 40), idempotency key, COMMIT
  S-->>AI: correction +3, effective 43 → 40, balance 960
  AI->>S: get_statement {account_id: "acme"}
  S-->>AI: #1 +1000 · #2 -43 · #3 +3 "wrong rate applied", balance 960
  Note over C,D: Correcting evt-1 again restates the target against #2, never against #3.<br/>A target of 0 voids the charge.
```
