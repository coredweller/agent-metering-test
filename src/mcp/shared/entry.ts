/** Ledger entries as MCP clients see them: one schema and presenter per kind. */
import * as z from 'zod';
import { formatSignedTokens, formatTokens } from '../../core/index.js';
import type { ChargeRow, CorrectionRow, EntryRow, GrantRow } from '../../db/index.js';
import { createdAt, tokens } from './fields.js';

const common = {
  seq: z.number().int().describe('Position in the ledger; use it as entry_seq to correct this entry'),
  amount: z.string().describe('Signed effect on the balance in tokens, e.g. "+1000", "-43", "+3"'),
  created_at: createdAt,
};

export const GrantEntry = z.object({
  kind: z.literal('grant'),
  ...common,
  reason: z.string().nullable(),
  idempotency_id: z.string().nullable(),
});

export const ChargeEntry = z.object({
  kind: z.literal('charge'),
  ...common,
  event_id: z.string(),
  execution_id: z.string(),
  model: z.string(),
  rate_id: z.number().int().describe('The rate version this charge was priced at (D5)'),
  input_tokens: z.number().int().describe('Input model tokens'),
  output_tokens: z.number().int().describe('Output model tokens'),
});

export const CorrectionEntry = z.object({
  kind: z.literal('correction'),
  ...common,
  corrects_seq: z.number().int().describe('The original entry this corrects'),
  corrects_kind: z.enum(['grant', 'charge']),
  target_amount: tokens('What the original entry amounts to after this correction'),
  reason: z.string(),
  idempotency_id: z.string().nullable(),
});

export const Entry = z.discriminatedUnion('kind', [GrantEntry, ChargeEntry, CorrectionEntry]);

export function grantEntry(row: GrantRow): z.infer<typeof GrantEntry> {
  return {
    kind: 'grant',
    seq: row.seq,
    amount: formatSignedTokens(row.amountMicro),
    created_at: row.createdAt,
    reason: row.reason,
    idempotency_id: row.idempotencyId,
  };
}

export function chargeEntry(row: ChargeRow): z.infer<typeof ChargeEntry> {
  return {
    kind: 'charge',
    seq: row.seq,
    amount: formatSignedTokens(row.amountMicro),
    created_at: row.createdAt,
    event_id: row.eventId,
    execution_id: row.executionId,
    model: row.rate.model,
    rate_id: row.rate.id,
    input_tokens: row.inputTokens,
    output_tokens: row.outputTokens,
  };
}

export function correctionEntry(row: CorrectionRow): z.infer<typeof CorrectionEntry> {
  return {
    kind: 'correction',
    seq: row.seq,
    amount: formatSignedTokens(row.amountMicro),
    created_at: row.createdAt,
    corrects_seq: row.correctsSeq,
    corrects_kind: row.correctsKind,
    target_amount: formatTokens(row.targetMicro),
    reason: row.reason,
    idempotency_id: row.idempotencyId,
  };
}

export function entry(row: EntryRow): z.infer<typeof Entry> {
  switch (row.kind) {
    case 'grant':
      return grantEntry(row);
    case 'charge':
      return chargeEntry(row);
    case 'correction':
      return correctionEntry(row);
  }
}

/** One line for a text summary: "#2 charge -43 (evt-1, run-17, model-a)". */
export function describeEntry(row: EntryRow): string {
  const head = `#${row.seq} ${row.kind} ${formatSignedTokens(row.amountMicro)}`;
  switch (row.kind) {
    case 'grant':
      return row.reason === null ? head : `${head} (${row.reason})`;
    case 'charge':
      return `${head} (${row.eventId}, ${row.executionId}, ${row.rate.model})`;
    case 'correction':
      return `${head} (corrects #${row.correctsSeq} to ${formatTokens(row.targetMicro)}: ${row.reason})`;
  }
}
