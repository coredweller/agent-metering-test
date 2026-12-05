/**
 * Branded identifiers. Every ID is trimmed and case-sensitive (D16) and scoped per account (D10).
 * Error messages name fields as agents send them (snake_case).
 */
import { invalidInput } from './errors.js';

type Brand<B extends string> = string & { readonly _brand: B };

export type AccountId = Brand<'AccountId'>;
export type EventId = Brand<'EventId'>;
export type ExecutionId = Brand<'ExecutionId'>;
export type IdempotencyId = Brand<'IdempotencyId'>;
export type ModelName = Brand<'ModelName'>;

const MAX_ID_LENGTH = 128;

function cleanId(raw: string, field: string): string {
  const id = raw.trim();
  if (id.length === 0) throw invalidInput(`${field} must not be empty`);
  if (id.length > MAX_ID_LENGTH) throw invalidInput(`${field} must be at most ${MAX_ID_LENGTH} characters`);
  return id;
}

// Each constructor validates before branding; these are the only places the brands are asserted.
export const toAccountId = (raw: string): AccountId => cleanId(raw, 'account_id') as AccountId;
export const toEventId = (raw: string): EventId => cleanId(raw, 'event_id') as EventId;
export const toExecutionId = (raw: string): ExecutionId => cleanId(raw, 'execution_id') as ExecutionId;
export const toIdempotencyId = (raw: string): IdempotencyId => cleanId(raw, 'idempotency_id') as IdempotencyId;
export const toModelName = (raw: string): ModelName => cleanId(raw, 'model') as ModelName;

export function toOptionalIdempotencyId(raw: string | undefined): IdempotencyId | null {
  return raw === undefined ? null : toIdempotencyId(raw);
}
