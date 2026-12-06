# Agent Metering

An append-only ledger of the tokens an account is granted and spends on AI agent usage. It answers what an account holds, what each execution cost and why.

## People

**Account Owner**:
The customer who holds an account and asks what it holds and where its tokens went.
_Avoid_: Customer, user, tenant

**Platform Operator**:
The person who funds accounts, sets rates and corrects mistakes.
_Avoid_: Admin, billing team

**Agent Runtime**:
The trusted system that runs agents and reports their usage events.
_Avoid_: Agent, client, ingester

## Units

**Token**:
The unit of value an account holds and spends. Not to be confused with a model token.
_Avoid_: Credit, coin, unit

**Micro-token**:
One millionth of a token, the smallest amount the ledger can hold. Every amount is a whole number of micro-tokens.
_Avoid_: Cent, fraction

**Model token**:
A unit of text a model reads (input) or writes (output). Usage is counted in model tokens and charged in tokens.
_Avoid_: Token (on its own), LLM token

## Accounts and the ledger

**Account**:
A named holder of tokens, identified by an ID that is case-sensitive. It comes into being with its first grant and is never removed.
_Avoid_: Wallet, customer, tenant

**Ledger**:
The ordered, append-only record of every grant, charge and correction on every account. Nothing in it is ever changed or removed.
_Avoid_: Journal, transaction log

**Entry**:
One record in the ledger: a grant, a charge or a correction, with a signed amount and its place in the recording order.
_Avoid_: Transaction, line item, row

**Balance**:
The sum of all entry amounts on an account. It is always computed, never kept separately.
_Avoid_: Credit, remaining tokens

**Overdrawn**:
The state of an account whose balance is below zero. Usage is still recorded on an overdrawn account.
_Avoid_: Negative, in debt, blocked

**Statement**:
The entries of one account in recording order, each with the balance after it.
_Avoid_: Invoice, history, report

## Entries

**Grant**:
An entry that adds a positive number of tokens to an account.
_Avoid_: Top-up, deposit, credit

**Charge**:
An entry that takes tokens from an account for one usage event, priced at one rate version.
_Avoid_: Debit, cost, fee

**Correction**:
An entry that changes the effective amount of an earlier grant or charge to a target amount, with a reason. It always points at the original entry, never at another correction.
_Avoid_: Adjustment, refund, reversal, edit

**Target amount**:
What a correction says the original entry should amount to from now on (zero or more). Zero voids the original.
_Avoid_: Delta, difference, new value

**Effective amount**:
An original entry's amount plus the amounts of all its corrections.
_Avoid_: Net amount, current amount, adjusted amount

## Usage and pricing

**Usage event**:
One report from the agent runtime of the input and output model tokens a model used, identified by an event ID unique within its account.
_Avoid_: Usage record, call, request

**Execution**:
One agent run, identified by an execution ID within its account, made up of one or more usage events.
_Avoid_: Run (as a term), job, session

**Execution cost**:
The sum of the effective amounts of an execution's charges.
_Avoid_: Run cost, total

**Rate**:
The price of a model, in tokens per 1,000 input model tokens and per 1,000 output model tokens.
_Avoid_: Price list, tariff, pricing

**Rate version**:
One rate as it was set at one moment. Setting a new rate adds a version and leaves earlier ones in place; each charge keeps the version in effect when its usage event was first recorded.
_Avoid_: Rate revision, current price

## Retries

**Idempotency ID**:
A caller-chosen ID that makes a grant or correction safe to retry. For usage events, the event ID plays this role.
_Avoid_: Request ID, dedupe key, nonce

**Replay**:
The answer to a retry with the same ID and the same request: the original result, with nothing new recorded.
_Avoid_: Duplicate, re-run

**Conflict**:
A request that reuses an ID with different content. It is rejected and nothing is recorded.
_Avoid_: Duplicate, collision
