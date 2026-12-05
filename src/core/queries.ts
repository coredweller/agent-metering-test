/** Balance and statement for one account (FR-04, D2, D12, D17). */
import { countEntries, type Db, listStatement, type StatementRow, sumAccount, withTransaction } from '../db/index.js';
import { type AccountId, toAccountId } from './ids.js';
import { requireAccount, wholeNumberInRange } from './validate.js';

export interface Balance {
  readonly accountId: AccountId;
  /** When the account's first grant created it (UTC, ISO-8601). */
  readonly accountCreatedAt: string;
  readonly balanceMicro: bigint;
  /** D2: the balance is below zero; usage keeps being recorded. */
  readonly overdrawn: boolean;
}

export function getBalance(db: Db, input: { readonly accountId: string }): Balance {
  const accountId = toAccountId(input.accountId);
  return withTransaction(db, 'read', () => {
    const account = requireAccount(db, accountId);
    const balanceMicro = sumAccount(db, accountId);
    return { accountId, accountCreatedAt: account.createdAt, balanceMicro, overdrawn: balanceMicro < 0n };
  });
}

export const STATEMENT_PAGE = { defaultLimit: 20, maxLimit: 100 } as const;

export interface StatementInput {
  readonly accountId: string;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface Statement extends Balance {
  /** This page of entries, oldest first, each with the balance after it. */
  readonly lines: readonly StatementRow[];
  /** All entries on the account. */
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export function getStatement(db: Db, input: StatementInput): Statement {
  const accountId = toAccountId(input.accountId);
  const limit = wholeNumberInRange(input.limit ?? STATEMENT_PAGE.defaultLimit, 'limit', 1, STATEMENT_PAGE.maxLimit);
  const offset = wholeNumberInRange(input.offset ?? 0, 'offset', 0, Number.MAX_SAFE_INTEGER);
  return withTransaction(db, 'read', () => {
    const account = requireAccount(db, accountId);
    const balanceMicro = sumAccount(db, accountId);
    return {
      accountId,
      accountCreatedAt: account.createdAt,
      balanceMicro,
      overdrawn: balanceMicro < 0n,
      lines: listStatement(db, accountId, limit, offset),
      total: countEntries(db, accountId),
      limit,
      offset,
    };
  });
}
