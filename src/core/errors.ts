/**
 * Domain errors. Core operations throw these; defineTool() in src/mcp/tool.ts is the only place
 * one becomes an MCP result. Anything else thrown is a bug and is reported as an internal error.
 */

export const DOMAIN_ERROR_CODES = [
  'ACCOUNT_NOT_FOUND',
  'NO_RATE',
  'CONFLICT',
  'INVALID_INPUT',
  'ENTRY_NOT_FOUND',
  'CANNOT_CORRECT_CORRECTION',
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export class DomainError extends Error {
  override readonly name = 'DomainError';
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function invalidInput(message: string): DomainError {
  return new DomainError('INVALID_INPUT', message);
}
