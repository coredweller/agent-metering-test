/** Grant tokens to an account; the first grant creates the account (FR-01, D16, D11). */
import {
  type Db,
  findEntryByIdempotencyId,
  type GrantRow,
  insertAccountIfMissing,
  insertGrant,
  withTransaction,
} from '../db/index.js';
import { DomainError, invalidInput } from './errors.js';
import { toAccountId, toOptionalIdempotencyId } from './ids.js';
import { formatTokens, parseAmount } from './money.js';
import { balanceOf, type BalanceState } from './queries.js';
import { optionalText } from './validate.js';

export interface GrantInput {
  readonly accountId: string;
  /** Decimal tokens, > 0. Optional in the type only so a missing amount gets a clear INVALID_INPUT. */
  readonly amount?: string | undefined;
  readonly reason?: string | undefined;
  readonly idempotencyId?: string | undefined;
}

export interface GrantResult extends BalanceState {
  readonly grant: GrantRow;
  readonly accountCreated: boolean;
  /** True when this call repeated an earlier one with the same idempotency ID; nothing new was recorded. */
  readonly replayed: boolean;
}

export function grant(db: Db, input: GrantInput): GrantResult {
  const accountId = toAccountId(input.accountId);
  if (input.amount === undefined) throw invalidInput('amount is required: the number of tokens to grant, such as "1000"');
  const amountMicro = parseAmount(input.amount, 'amount');
  if (amountMicro <= 0n) {
    throw invalidInput(
      `amount must be greater than 0 (got "${input.amount}"). To reduce an earlier grant, correct that grant instead.`,
    );
  }
  const reason = optionalText(input.reason, 'reason');
  const idempotencyId = toOptionalIdempotencyId(input.idempotencyId);

  return withTransaction(db, 'write', () => {
    if (idempotencyId !== null) {
      const earlier = findEntryByIdempotencyId(db, accountId, idempotencyId);
      if (earlier !== null) {
        if (earlier.kind !== 'grant' || earlier.amountMicro !== amountMicro || earlier.reason !== reason) {
          throw new DomainError(
            'CONFLICT',
            `idempotency_id "${idempotencyId}" was already used on account "${accountId}" for a different request ` +
              `(entry ${earlier.seq}, a ${earlier.kind} of ${formatTokens(earlier.amountMicro)}). ` +
              'Nothing was recorded. Use a new idempotency_id for a new request.',
          );
        }
        return { grant: earlier, accountCreated: false, replayed: true, ...balanceOf(db, accountId) };
      }
    }
    const accountCreated = insertAccountIfMissing(db, accountId);
    const row = insertGrant(db, { accountId, amountMicro, reason, idempotencyId });
    return { grant: row, accountCreated, replayed: false, ...balanceOf(db, accountId) };
  });
}
