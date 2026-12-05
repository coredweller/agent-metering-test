/** Rate versions as MCP clients see them. */
import * as z from 'zod';
import { formatTokens } from '../../core/index.js';
import type { RateRow } from '../../db/index.js';
import { createdAt, tokens } from './fields.js';

export const Rate = z.object({
  rate_id: z.number().int().describe('Rate version; the highest per model is current'),
  model: z.string(),
  input_price_per_1k: tokens('Price per 1,000 input model tokens'),
  output_price_per_1k: tokens('Price per 1,000 output model tokens'),
  created_at: createdAt,
});

export function rate(row: RateRow): z.infer<typeof Rate> {
  return {
    rate_id: row.id,
    model: row.model,
    input_price_per_1k: formatTokens(row.inputMicroPer1k),
    output_price_per_1k: formatTokens(row.outputMicroPer1k),
    created_at: row.createdAt,
  };
}

/** "model-a v1: 2 in / 6 out per 1,000 model tokens" */
export function describeRate(row: RateRow): string {
  return `${row.model} v${row.id}: ${formatTokens(row.inputMicroPer1k)} in / ${formatTokens(row.outputMicroPer1k)} out per 1,000 model tokens`;
}
