/** Input checks shared by the core operations. All throw INVALID_INPUT or ACCOUNT_NOT_FOUND. */
import { type AccountRow, type Db, findAccount, LIMITS } from '../db/index.js';
import { DomainError, invalidInput } from './errors.js';
import type { AccountId } from './ids.js';

const MAX_TEXT_LENGTH = 500;

/** Optional free text: trimmed; blank counts as absent. */
export function optionalText(raw: string | undefined, field: string): string | null {
  if (raw === undefined) return null;
  const text = raw.trim();
  if (text.length === 0) return null;
  if (text.length > MAX_TEXT_LENGTH) throw invalidInput(`${field} must be at most ${MAX_TEXT_LENGTH} characters`);
  return text;
}

export function requiredText(raw: string, field: string): string {
  const text = optionalText(raw, field);
  if (text === null) throw invalidInput(`${field} is required and must not be blank`);
  return text;
}

/** D13: a count of model tokens is a whole number ≥ 0; 0 is valid. */
export function modelTokenCount(raw: number, field: string): number {
  if (!Number.isSafeInteger(raw) || raw < 0 || raw > LIMITS.maxModelTokens) {
    throw invalidInput(`${field} must be a whole number from 0 to ${LIMITS.maxModelTokens} (got ${String(raw)})`);
  }
  return raw;
}

export function wholeNumberInRange(raw: number, field: string, min: number, max: number): number {
  if (!Number.isSafeInteger(raw) || raw < min || raw > max) {
    throw invalidInput(`${field} must be a whole number from ${min} to ${max} (got ${String(raw)})`);
  }
  return raw;
}

/** D16: only a grant creates an account; everything else needs it to exist. */
export function requireAccount(db: Db, accountId: AccountId): AccountRow {
  const account = findAccount(db, accountId);
  if (account === null) {
    throw new DomainError(
      'ACCOUNT_NOT_FOUND',
      `Account "${accountId}" does not exist. Account IDs are case-sensitive; an account is created by its first grant.`,
    );
  }
  return account;
}
