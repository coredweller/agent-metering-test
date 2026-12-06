/** Balance and statement for one account (FR-04, D2, D12, D17). */
import { countEntries, type Db, listStatement, type StatementRow, sumAccount, withTransaction } from '../db/index.js';
import { type AccountId, toAccountId } from './ids.js';
import { type PageInfo, pageInfo, pageRequest } from './paging.js';
import { requireAccount } from './validate.js';

/** An account's balance as every operation reports it. */
export interface BalanceState {
  readonly balanceMicro: bigint;
  /** D2: the balance is below zero; usage keeps being recorded. */
  readonly overdrawn: boolean;
}

/** D12: the balance is the sum of the account's entries. The one place "overdrawn" is decided. */
export function balanceOf(db: Db, accountId: AccountId): BalanceState {
  const balanceMicro = sumAccount(db, accountId);
  return { balanceMicro, overdrawn: balanceMicro < 0n };
}

export interface Balance extends BalanceState {
  readonly accountId: AccountId;
  /** When the account's first grant created it (UTC, ISO-8601). */
  readonly accountCreatedAt: string;
}

export function getBalance(db: Db, input: { readonly accountId: string }): Balance {
  const accountId = toAccountId(input.accountId);
  return withTransaction(db, 'read', () => {
    const account = requireAccount(db, accountId);
    return { accountId, accountCreatedAt: account.createdAt, ...balanceOf(db, accountId) };
  });
}

export interface StatementInput {
  readonly accountId: string;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface Statement extends Balance, PageInfo {
  /** This page of entries, oldest first, each with the balance after it. */
  readonly lines: readonly StatementRow[];
}

export function getStatement(db: Db, input: StatementInput): Statement {
  const accountId = toAccountId(input.accountId);
  const page = pageRequest(input);
  return withTransaction(db, 'read', () => {
    const account = requireAccount(db, accountId);
    const lines = listStatement(db, accountId, page.limit, page.offset);
    return {
      accountId,
      accountCreatedAt: account.createdAt,
      ...balanceOf(db, accountId),
      lines,
      ...pageInfo(page, lines.length, countEntries(db, accountId)),
    };
  });
}
