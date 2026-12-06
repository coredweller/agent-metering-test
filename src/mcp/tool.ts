/**
 * defineTool(): the single place a tool call becomes an MCP result. Success → a text summary
 * (plus the JSON, for clients that ignore structuredContent) and structuredContent. A DomainError
 * → `isError: true` with its code and message. Anything else is a bug: logged to stderr in full,
 * and the client gets a generic message without internals.
 */
import type { CallToolResult, McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import type * as z from 'zod';
import { DomainError, type DomainErrorCode } from '../core/index.js';
import type { Db } from '../db/index.js';
import { logger } from '../logger.js';

/** What to do next, appended to each error so an agent can recover without guessing. */
const NEXT_STEP: Record<DomainErrorCode, string> = {
  ACCOUNT_NOT_FOUND: 'Tell the user the account does not exist. Check the ID (case-sensitive); a grant creates an account.',
  ENTRY_NOT_FOUND: 'Tell the user it does not exist. Check the ID (case-sensitive) or read get_statement.',
  NO_RATE: 'Nothing was recorded. Ask the Platform Operator to set a rate with set_rate, then retry the identical call.',
  CONFLICT: 'Nothing was recorded. Do not retry: the ID was already used for a different request.',
  INVALID_INPUT: 'Nothing was recorded. Fix the named field and call again.',
  CANNOT_CORRECT_CORRECTION: 'Nothing was recorded. Correct the original entry instead, giving its new target amount.',
};

export interface ToolOutcome<O extends z.ZodObject> {
  /** A short human summary; the structured data follows it in the text content. */
  readonly summary: string;
  readonly data: z.output<O>;
}

export interface ToolDefinition<I extends z.ZodObject, O extends z.ZodObject> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly input: I;
  readonly output: O;
  readonly annotations: Required<Pick<ToolAnnotations, 'readOnlyHint' | 'destructiveHint' | 'idempotentHint' | 'openWorldHint'>>;
  readonly run: (db: Db, args: z.output<I>) => ToolOutcome<O>;
}

function success(outcome: { readonly summary: string; readonly data: Record<string, unknown> }): CallToolResult {
  return {
    content: [{ type: 'text', text: `${outcome.summary}\n\n${JSON.stringify(outcome.data, null, 2)}` }],
    structuredContent: outcome.data,
  };
}

export function failure(tool: string, error: unknown): CallToolResult {
  if (error instanceof DomainError) {
    logger.info('tool rejected', { tool, code: error.code, message: error.message });
    return { content: [{ type: 'text', text: `${error.code}: ${error.message}\n${NEXT_STEP[error.code]}` }], isError: true };
  }
  logger.error('tool failed unexpectedly', { tool, err: error });
  return {
    content: [
      {
        type: 'text',
        text: 'INTERNAL_ERROR: The server hit an unexpected error; details are in its log. ' +
          'Check get_statement before retrying anything that is not idempotent.',
      },
    ],
    isError: true,
  };
}

export function defineTool<I extends z.ZodObject, O extends z.ZodObject>(server: McpServer, db: Db, tool: ToolDefinition<I, O>): void {
  // The SDK's callback type is conditional on the schema type, which TypeScript cannot resolve
  // for a generic I. Registering the widened schema and re-parsing with the tool's own schema
  // keeps `run` fully typed without a cast; the SDK has already validated, so this cannot fail.
  const inputSchema: z.ZodObject = tool.input;
  const outputSchema: z.ZodObject = tool.output;
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema,
      outputSchema,
      annotations: tool.annotations,
    },
    (args) => {
      try {
        return success(tool.run(db, tool.input.parse(args)));
      } catch (error) {
        return failure(tool.name, error);
      }
    },
  );
}
