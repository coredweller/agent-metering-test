/** Account Owner tools: balance, statement (FR-04, D2, D12, D17) and execution cost (FR-06, D14). */
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type Balance, explainExecution, formatTokens, getBalance, getStatement, STATEMENT_PAGE } from '../../core/index.js';
import type { Db } from '../../db/index.js';
import { ChargeEntry, chargeEntry, CorrectionEntry, correctionEntry, describeEntry, Entry, entry } from '../shared/entry.js';
import { accountIdInput, tokens } from '../shared/fields.js';
import { defineTool } from '../tool.js';

const balanceFields = {
  account_id: z.string(),
  account_created_at: z.string().describe("When the account's first grant created it (UTC, ISO-8601)"),
  balance: tokens('Current balance; negative when overdrawn'),
  overdrawn: z.boolean().describe('True when the balance is below zero (usage is still recorded)'),
};

function balanceData(result: Balance) {
  return {
    account_id: result.accountId,
    account_created_at: result.accountCreatedAt,
    balance: formatTokens(result.balanceMicro),
    overdrawn: result.overdrawn,
  };
}

function balanceSentence(result: Balance): string {
  return `${result.accountId} balance: ${formatTokens(result.balanceMicro)}${result.overdrawn ? ' (overdrawn)' : ''}.`;
}

export function registerQueryTools(server: McpServer, db: Db): void {
  defineTool(server, db, {
    name: 'get_balance',
    title: 'Get an account balance',
    description: 'Account Owner: the current balance of an account (the sum of all its ledger entries). A negative balance is reported as overdrawn.',
    input: z.object({ account_id: accountIdInput }),
    output: z.object(balanceFields),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (database, args) => {
      const result = getBalance(database, { accountId: args.account_id });
      return { summary: balanceSentence(result), data: balanceData(result) };
    },
  });

  defineTool(server, db, {
    name: 'get_statement',
    title: 'Get an account statement',
    description:
      'Account Owner or Platform Operator: the ledger entries of an account in recording order, oldest first, each with ' +
      'the balance after it. Corrections appear as their own entries with their reason. Paged: use next_offset for more.',
    input: z.object({
      account_id: accountIdInput,
      limit: z
        .number()
        .int()
        .min(1)
        .max(STATEMENT_PAGE.maxLimit)
        .optional()
        .describe(`Entries per page, 1 to ${STATEMENT_PAGE.maxLimit} (default ${STATEMENT_PAGE.defaultLimit})`),
      offset: z.number().int().min(0).optional().describe('Entries to skip (default 0); use next_offset from the previous page'),
    }),
    output: z.object({
      ...balanceFields,
      lines: z
        .array(z.intersection(Entry, z.object({ balance_after: tokens('Balance immediately after this entry') })))
        .describe('This page of entries, oldest first'),
      total: z.number().int().describe('All entries on the account'),
      count: z.number().int().describe('Entries on this page'),
      limit: z.number().int(),
      offset: z.number().int(),
      has_more: z.boolean(),
      next_offset: z.number().int().nullable().describe('Pass as offset to get the next page; null on the last page'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (database, args) => {
      const result = getStatement(database, { accountId: args.account_id, limit: args.limit, offset: args.offset });
      const end = result.offset + result.lines.length;
      const hasMore = end < result.total;
      const shown = result.lines.length === 0 ? 'No entries on this page.' : result.lines.map(describeEntry).join('\n');
      const page = `Entries ${result.offset + 1}–${end} of ${result.total}${hasMore ? `; more from offset ${end}` : ''}.`;
      return {
        summary: `${balanceSentence(result)}\n${page}\n${shown}`,
        data: {
          ...balanceData(result),
          lines: result.lines.map((line) => ({ ...entry(line), balance_after: formatTokens(line.runningMicro) })),
          total: result.total,
          count: result.lines.length,
          limit: result.limit,
          offset: result.offset,
          has_more: hasMore,
          next_offset: hasMore ? end : null,
        },
      };
    },
  });

  defineTool(server, db, {
    name: 'explain_execution',
    title: 'Explain what an execution cost',
    description:
      'Account Owner: what one execution (e.g. "run-17") cost and why: every usage event behind it with its model, ' +
      'input and output model tokens and rate version, plus any corrections with their reasons. ' +
      'Use it to answer "why did our balance drop after run-X?".',
    input: z.object({
      account_id: accountIdInput,
      execution_id: z.string().describe('The execution ID, e.g. "run-17". Case-sensitive'),
    }),
    output: z.object({
      account_id: z.string(),
      execution_id: z.string(),
      original_cost: tokens('Sum of the charges as first recorded'),
      effective_cost: tokens('What the execution costs now, after corrections'),
      charges: z.array(
        z.object({
          entry: ChargeEntry,
          input_cost: tokens('Cost of the input model tokens, as first recorded'),
          output_cost: tokens('Cost of the output model tokens, as first recorded'),
          original_cost: tokens('The charge as first recorded'),
          corrections: z.array(CorrectionEntry).describe('Corrections to this charge, oldest first, with reasons'),
          effective_cost: tokens('The charge after its corrections'),
        }),
      ),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (database, args) => {
      const result = explainExecution(database, { accountId: args.account_id, executionId: args.execution_id });
      const lines = result.charges.flatMap((item) => [
        `${item.charge.eventId}: ${item.charge.rate.model} rate v${item.charge.rate.id}, ` +
          `${item.charge.inputTokens} in / ${item.charge.outputTokens} out → ` +
          `${formatTokens(item.price.inputMicro)} + ${formatTokens(item.price.outputMicro)} = ${formatTokens(item.price.totalMicro)}`,
        ...item.corrections.map((fix) => `  corrected to ${formatTokens(fix.targetMicro)}: ${fix.reason}`),
      ]);
      const corrected = result.effectiveMicro === result.originalMicro ? '' : ` (originally ${formatTokens(result.originalMicro)})`;
      return {
        summary: `${result.executionId} on ${result.accountId} cost ${formatTokens(result.effectiveMicro)}${corrected}.\n${lines.join('\n')}`,
        data: {
          account_id: result.accountId,
          execution_id: result.executionId,
          original_cost: formatTokens(result.originalMicro),
          effective_cost: formatTokens(result.effectiveMicro),
          charges: result.charges.map((item) => ({
            entry: chargeEntry(item.charge),
            input_cost: formatTokens(item.price.inputMicro),
            output_cost: formatTokens(item.price.outputMicro),
            original_cost: formatTokens(item.price.totalMicro),
            corrections: item.corrections.map(correctionEntry),
            effective_cost: formatTokens(item.effectiveMicro),
          })),
        },
      };
    },
  });
}
