---
status: accepted
---

# Append-only ledger, target-amount corrections, enforced in code without triggers

Nothing in the database is ever updated or deleted, in any table. Balance is `SUM(entries.amount_micro)` and is never stored. A mistake is fixed by appending a **correction** that names a **target amount** (≥ 0; 0 voids the original) and a reason. The service records the difference between that target and the original's current effective amount. A correction always points at the original grant or charge, never at another correction, so a later correction of the same entry simply restates the target. We chose this so that every number an Account Owner sees can be explained by the entries behind it, including who corrected what and why. A target is also safer to retry than a difference: re-sending "make it 40" cannot move the balance twice.

## Schema shape

There is a shared `entries` table (seq, account, kind, signed amount) plus one table per kind (`grants`, `charges`, `corrections`) and `idempotency_keys`. No column is NULL just because of the row's kind, and nothing derivable is stored: a charge keeps its model-token counts and rate version, not its model or its input/output split. Composite foreign keys on `(seq, account_id, kind)` make a detail row attach only to an entry of its own kind and account. A correction's second key, `(corrects_seq, account_id, corrects_kind ∈ {grant, charge})`, stops it targeting a correction or another account's entry. `entries.seq` (`AUTOINCREMENT`) is the statement order.

## Enforced in code, not by triggers

Append-only is enforced by **structure, runtime checks and a test**, with no `BEFORE UPDATE/DELETE` triggers:

- `src/db/connection.ts` is the only module that imports `node:sqlite`, and the connection never leaves `src/db/`. Everything else holds an opaque `Db` handle and can only call what `src/db/index.ts` exports: SELECTs and plain INSERTs (`ON CONFLICT DO NOTHING` is allowed).
- At runtime, `reader()` accepts only one SELECT (or `WITH … SELECT`) and `writer()` only one plain `INSERT INTO`, inside a write transaction; either refuses a statement using UPDATE, DELETE, REPLACE, DROP, ALTER, CREATE, PRAGMA or ATTACH. The connection also installs a SQLite authorizer (`setAuthorizer`, which is why the project requires Node ≥ 24.10) after creating the schema, so SQLite itself denies everything except reads, inserts into ledger tables and transactions. This is a SQLite API on our own connection, not a trigger: nothing is stored in the schema.
- `test/append-only.test.ts` fails if any file in `src/` or `scripts/` contains UPDATE … SET, DELETE FROM, REPLACE, `DO UPDATE`, DROP, CREATE TRIGGER or a cascading foreign-key action, or if `node:sqlite` is imported elsewhere. It also checks that the created schema has no triggers and that every entry has exactly one kind row after each operation.
- Derived amounts (charge = model tokens × rate; correction = target − effective) are computed and checked in `src/core`. CHECK, UNIQUE and FOREIGN KEY constraints remain in the schema.

We rejected triggers because they hide behaviour in the schema, are easy to drop silently, and still would not stop someone who opens the file with another tool. The code-level guard covers everything this service can do, and the test keeps it that way.

## Consequences

- **Accepted risk:** anyone with direct access to the SQLite file (the `sqlite3` CLI, a GUI) can still edit or delete rows. This build does not detect it. Phase 2 could add a hash chain over entries if tamper evidence is needed.
- Balance is a `SUM` over an indexed `(account_id, seq)` range. If accounts ever grow to millions of entries, add a balance snapshot as a new append-only table instead of a stored running balance.
- A grant can be corrected to 0, but the account stays: accounts are never removed.
