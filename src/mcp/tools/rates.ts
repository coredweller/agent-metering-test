/** Platform Operator tools for model rates (FR-02, D5, D15). Rates are versioned, never edited. */
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { listRates, setRate } from '../../core/index.js';
import type { Db } from '../../db/index.js';
import { describeRate, Rate, rate } from '../shared/rate.js';
import { defineTool } from '../tool.js';

const priceInput = (side: string) =>
  z.string().describe(`Tokens per 1,000 ${side} model tokens, as a decimal string > 0 with up to 3 decimals, e.g. "2" or "0.125"`);

export function registerRateTools(server: McpServer, db: Db): void {
  defineTool(server, db, {
    name: 'set_rate',
    title: 'Set the rate for a model',
    description:
      'Platform Operator: set or change the price of a model. This records a new rate version; usage recorded ' +
      'from now on uses it, and existing charges keep the rate they were priced at. Setting the current rate again changes nothing.',
    input: z.object({
      model: z.string().describe('The model name, e.g. "model-a". Case-sensitive'),
      input_price_per_1k: priceInput('input'),
      output_price_per_1k: priceInput('output'),
    }),
    output: z.object({
      rate: Rate,
      previous: Rate.nullable().describe('The rate it replaces; null for a new model'),
      unchanged: z.boolean().describe('True when the model already had exactly this rate; no new version was recorded'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (database, args) => {
      const result = setRate(database, {
        model: args.model,
        inputPricePer1k: args.input_price_per_1k,
        outputPricePer1k: args.output_price_per_1k,
      });
      const summary = result.unchanged
        ? `Unchanged: ${describeRate(result.rate)} is already current.`
        : result.previous === null
          ? `Set ${describeRate(result.rate)}.`
          : `Set ${describeRate(result.rate)} (replaces ${describeRate(result.previous)}).`;
      return {
        summary,
        data: {
          rate: rate(result.rate),
          previous: result.previous === null ? null : rate(result.previous),
          unchanged: result.unchanged,
        },
      };
    },
  });

  defineTool(server, db, {
    name: 'list_rates',
    title: 'List model rates',
    description:
      'Platform Operator or Account Owner: without a model, the current rate of every model; ' +
      'with a model, every rate version for it, oldest first.',
    input: z.object({
      model: z.string().optional().describe('Show the full rate history of this model'),
    }),
    output: z.object({
      scope: z.enum(['current', 'history']).describe('current: the current rate of every model; history: every version of one model'),
      rates: z.array(Rate),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (database, args) => {
      const result = listRates(database, { model: args.model });
      const lines = result.rates.map(describeRate);
      const heading = result.scope === 'current' ? 'Current rates' : `Rate history for ${args.model ?? ''}`;
      return {
        summary: lines.length === 0 ? `${heading}: none set.` : `${heading}:\n${lines.join('\n')}`,
        data: { scope: result.scope, rates: result.rates.map(rate) },
      };
    },
  });
}
