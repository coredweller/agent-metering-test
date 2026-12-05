/** Agent Runtime tool: record one usage event (FR-03, D2, D5, D6, D7, D13). */
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { formatTokens, recordUsage } from '../../core/index.js';
import type { Db } from '../../db/index.js';
import { ChargeEntry, chargeEntry } from '../shared/entry.js';
import { accountIdInput, balanceAfter, tokens } from '../shared/fields.js';
import { defineTool } from '../tool.js';

const modelTokensInput = (side: string) => z.number().int().min(0).describe(`${side} model tokens used, a whole number ≥ 0`);

export function registerUsageTools(server: McpServer, db: Db): void {
  defineTool(server, db, {
    name: 'record_usage',
    title: 'Record a usage event',
    description:
      'Agent Runtime: charge an account for one usage event, priced at the current rate for the model. ' +
      'Idempotent per (account_id, event_id): retrying with the identical payload is safe and returns the original result; ' +
      'the same event_id with any different field is a CONFLICT. Usage beyond the balance is still recorded (the account becomes overdrawn).',
    input: z.object({
      account_id: accountIdInput,
      event_id: z.string().describe('Stable, unique ID of this usage event within the account'),
      execution_id: z.string().describe('The execution (run) this event belongs to, e.g. "run-17"'),
      model: z.string().describe('The model used. It must have a rate (see list_rates)'),
      input_tokens: modelTokensInput('Input'),
      output_tokens: modelTokensInput('Output'),
    }),
    output: z.object({
      account_id: z.string(),
      replayed: z.boolean().describe('True when this event was already recorded with this identical payload; nothing new was recorded'),
      entry: ChargeEntry,
      input_cost: tokens('Cost of the input model tokens'),
      output_cost: tokens('Cost of the output model tokens'),
      cost: tokens('Total charge (input + output)'),
      ...balanceAfter,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (database, args) => {
      const result = recordUsage(database, {
        accountId: args.account_id,
        eventId: args.event_id,
        executionId: args.execution_id,
        model: args.model,
        inputTokens: args.input_tokens,
        outputTokens: args.output_tokens,
      });
      const { charge, price } = result;
      const what = result.replayed ? 'Already recorded (replayed)' : 'Charged';
      return {
        summary:
          `${what} ${formatTokens(price.totalMicro)} (input ${formatTokens(price.inputMicro)} + output ${formatTokens(price.outputMicro)}) ` +
          `for ${charge.eventId} on ${charge.executionId}, ${charge.rate.model} rate v${charge.rate.id}. ` +
          `Balance: ${formatTokens(result.balanceMicro)}${result.balanceMicro < 0n ? ' (overdrawn)' : ''}.`,
        data: {
          account_id: charge.accountId,
          replayed: result.replayed,
          entry: chargeEntry(charge),
          input_cost: formatTokens(price.inputMicro),
          output_cost: formatTokens(price.outputMicro),
          cost: formatTokens(price.totalMicro),
          balance: formatTokens(result.balanceMicro),
          overdrawn: result.balanceMicro < 0n,
        },
      };
    },
  });
}
