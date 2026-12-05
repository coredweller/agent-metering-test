/** Platform Operator tools that change balances: grant (FR-01, D16) and correct (FR-05, D8). */
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { correct, formatTokens, grant } from '../../core/index.js';
import type { Db } from '../../db/index.js';
import { accountIdInput, balanceAfter, tokens } from '../shared/fields.js';
import { ChargeEntry, chargeEntry, CorrectionEntry, correctionEntry, describeEntry, GrantEntry, grantEntry } from '../shared/entry.js';
import { defineTool } from '../tool.js';

const idempotencyIdInput = z
  .string()
  .optional()
  .describe('Recommended. A unique ID for this request; retrying with the same ID and payload returns the original result instead of recording twice');

export function registerFundingTools(server: McpServer, db: Db): void {
  defineTool(server, db, {
    name: 'grant',
    title: 'Grant tokens to an account',
    description:
      'Platform Operator: add tokens to an account. The first grant to an unknown account creates it. ' +
      'The amount must be greater than 0; to reduce or void an earlier grant, use correct instead.',
    input: z.object({
      account_id: accountIdInput,
      amount: z.string().describe('Tokens to grant, as a decimal string > 0 with up to 6 decimals, e.g. "1000" or "12.5"'),
      reason: z.string().optional().describe('Why the tokens are granted, shown on the statement'),
      idempotency_id: idempotencyIdInput,
    }),
    output: z.object({
      account_id: z.string(),
      account_created: z.boolean().describe('True when this grant created the account'),
      replayed: z.boolean().describe('True when this repeated an earlier call with the same idempotency_id; nothing new was recorded'),
      entry: GrantEntry,
      ...balanceAfter,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (database, args) => {
      const result = grant(database, {
        accountId: args.account_id,
        amount: args.amount,
        reason: args.reason,
        idempotencyId: args.idempotency_id,
      });
      const what = result.replayed ? 'Already recorded (replayed)' : result.accountCreated ? 'Created the account and recorded' : 'Recorded';
      return {
        summary: `${what} ${describeEntry(result.grant)} on ${result.grant.accountId}. Balance: ${formatTokens(result.balanceMicro)}.`,
        data: {
          account_id: result.grant.accountId,
          account_created: result.accountCreated,
          replayed: result.replayed,
          entry: grantEntry(result.grant),
          balance: formatTokens(result.balanceMicro),
          overdrawn: result.balanceMicro < 0n,
        },
      };
    },
  });

  defineTool(server, db, {
    name: 'correct',
    title: 'Correct a grant or charge',
    description:
      'Platform Operator: fix a mistaken grant or charge. Give the amount the ORIGINAL entry should have from now on ' +
      '(not a difference); the ledger records the difference, with your reason. 0 voids the entry. ' +
      'Identify the original by entry_seq (from get_statement) or, for a charge, by event_id. ' +
      'A correction cannot itself be corrected: correct the original again with a new target.',
    input: z.object({
      account_id: accountIdInput,
      entry_seq: z.number().int().optional().describe('The original entry, by its seq on the statement. Give this or event_id'),
      event_id: z.string().optional().describe('The original charge, by its usage event ID. Give this or entry_seq'),
      target_amount: z.string().describe('What the original entry should amount to, as a decimal string ≥ 0, e.g. "40". "0" voids it'),
      reason: z.string().describe('Why, shown on the statement and in explain_execution'),
      idempotency_id: idempotencyIdInput,
    }),
    output: z.object({
      account_id: z.string(),
      replayed: z.boolean().describe('True when this repeated an earlier call with the same idempotency_id; nothing new was recorded'),
      correction: CorrectionEntry,
      original: z.discriminatedUnion('kind', [GrantEntry, ChargeEntry]),
      effective_before: tokens("The original's effective amount before this correction"),
      effective_after: tokens("The original's effective amount after it (the target)"),
      ...balanceAfter,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (database, args) => {
      const result = correct(database, {
        accountId: args.account_id,
        entrySeq: args.entry_seq,
        eventId: args.event_id,
        targetAmount: args.target_amount,
        reason: args.reason,
        idempotencyId: args.idempotency_id,
      });
      const what = result.replayed ? 'Already recorded (replayed)' : 'Recorded';
      return {
        summary:
          `${what} ${describeEntry(result.correction)}: #${result.original.seq} goes from ` +
          `${formatTokens(result.effectiveBeforeMicro)} to ${formatTokens(result.effectiveAfterMicro)}. ` +
          `Balance: ${formatTokens(result.balanceMicro)}.`,
        data: {
          account_id: result.correction.accountId,
          replayed: result.replayed,
          correction: correctionEntry(result.correction),
          original: result.original.kind === 'grant' ? grantEntry(result.original) : chargeEntry(result.original),
          effective_before: formatTokens(result.effectiveBeforeMicro),
          effective_after: formatTokens(result.effectiveAfterMicro),
          balance: formatTokens(result.balanceMicro),
          overdrawn: result.balanceMicro < 0n,
        },
      };
    },
  });
}
