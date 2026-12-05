/**
 * MCP smoke test (FR-06): a real SDK client talks to the real server over the in-memory
 * transport, so tool registration, schemas, error mapping and presentation are all exercised.
 */
import { Client } from '@modelcontextprotocol/client';
import { type CallToolResult, InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tableCounts } from '../src/db/index.js';
import { createServer } from '../src/mcp/create-server.js';
import { useFreshDb } from './helpers.js';
import { seedPrdScenario } from './prd.js';

const TOOLS = [
  'correct',
  'explain_execution',
  'get_balance',
  'get_statement',
  'grant',
  'list_rates',
  'record_usage',
  'set_rate',
] as const;

const USAGE = {
  account_id: 'acme',
  event_id: 'evt-1',
  execution_id: 'run-17',
  model: 'model-a',
  input_tokens: 12_500,
  output_tokens: 3_000,
};

function text(result: CallToolResult): string {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

describe('MCP server smoke test (FR-06)', () => {
  const db = useFreshDb();
  let client: Client;

  beforeEach(async () => {
    seedPrdScenario(db());
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createServer(db()).connect(serverTransport);
    client = new Client({ name: 'smoke-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
  });

  const call = (name: string, args: Record<string, unknown>): Promise<CallToolResult> => client.callTool({ name, arguments: args });

  it('sends non-empty instructions that cover amounts, idempotency and corrections', () => {
    const instructions = client.getInstructions() ?? '';
    expect(instructions.length).toBeGreaterThan(200);
    expect(instructions).toContain('record_usage is idempotent');
    expect(instructions).toContain('TARGET amount');
  });

  it('lists every tool with a title, description, input and output schema, and all four annotations', async () => {
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOLS]);
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(tool.outputSchema?.type, tool.name).toBe('object');
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: expect.any(Boolean),
        destructiveHint: false,
        idempotentHint: expect.any(Boolean),
        openWorldHint: false,
      });
    }
  });

  it('get_balance: acme is 957, with the account creation time', async () => {
    const result = await call('get_balance', { account_id: 'acme' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      account_id: 'acme',
      account_created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      balance: '957',
      overdrawn: false,
    });
    expect(text(result)).toContain('acme balance: 957.');
  });

  it('explain_execution: run-17 cost 43 = 25 + 18 for evt-1 on model-a', async () => {
    const result = await call('explain_execution', { account_id: 'acme', execution_id: 'run-17' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      execution_id: 'run-17',
      original_cost: '43',
      effective_cost: '43',
      charges: [
        {
          entry: { kind: 'charge', event_id: 'evt-1', model: 'model-a', input_tokens: 12_500, output_tokens: 3_000, amount: '-43' },
          input_cost: '25',
          output_cost: '18',
          corrections: [],
        },
      ],
    });
    expect(text(result)).toContain('run-17 on acme cost 43.');
  });

  it.each([
    ['get_balance', { account_id: 'nope' }, 'ACCOUNT_NOT_FOUND', '"nope" does not exist'],
    ['explain_execution', { account_id: 'nope', execution_id: 'run-17' }, 'ACCOUNT_NOT_FOUND', '"nope" does not exist'],
    ['explain_execution', { account_id: 'acme', execution_id: 'run-99' }, 'ENTRY_NOT_FOUND', '"run-99"'],
  ])('%s %o says clearly that it does not exist', async (tool, args, code, detail) => {
    const result = await call(tool, args);

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(new RegExp(`^${code}: `));
    expect(text(result)).toContain(detail);
    expect(result.structuredContent).toBeUndefined();
  });

  it('replays the PRD journey: retry, conflict, no rate, correction to 40 → 960', async () => {
    const retry = await call('record_usage', USAGE);
    expect(retry.structuredContent).toMatchObject({ replayed: true, cost: '43', balance: '957' });

    const before = tableCounts(db());
    const conflict = await call('record_usage', { ...USAGE, input_tokens: 1 });
    expect(text(conflict)).toMatch(/^CONFLICT: /);
    const noRate = await call('record_usage', { ...USAGE, event_id: 'evt-2', model: 'model-z' });
    expect(text(noRate)).toMatch(/^NO_RATE: /);
    expect(tableCounts(db())).toEqual(before);

    const fix = await call('correct', {
      account_id: 'acme',
      event_id: 'evt-1',
      target_amount: '40',
      reason: 'wrong rate applied',
      idempotency_id: 'fix-evt-1',
    });
    expect(fix.structuredContent).toMatchObject({
      correction: { kind: 'correction', amount: '+3', corrects_seq: 2, target_amount: '40', reason: 'wrong rate applied' },
      effective_before: '43',
      effective_after: '40',
      balance: '960',
    });

    const statement = await call('get_statement', { account_id: 'acme' });
    expect(statement.structuredContent).toMatchObject({
      balance: '960',
      total: 3,
      has_more: false,
      next_offset: null,
      lines: [
        { seq: 1, kind: 'grant', amount: '+1000', balance_after: '1000' },
        { seq: 2, kind: 'charge', amount: '-43', balance_after: '957' },
        { seq: 3, kind: 'correction', amount: '+3', balance_after: '960', reason: 'wrong rate applied' },
      ],
    });
  });

  it.each([
    ['a negative token count (schema)', 'record_usage', { ...USAGE, event_id: 'evt-3', input_tokens: -1 }],
    ['a missing field (schema)', 'record_usage', { account_id: 'acme', event_id: 'evt-3' }],
    ['a float amount (core)', 'grant', { account_id: 'acme', amount: '1.0000001' }],
    ['a zero grant to a new account (core)', 'grant', { account_id: 'new-co', amount: '0' }],
  ])('rejects %s as an error result and records nothing', async (_label, tool, args) => {
    const before = tableCounts(db());

    const result = await call(tool, args);

    expect(result.isError).toBe(true);
    expect(text(result).length).toBeGreaterThan(0);
    expect(tableCounts(db())).toEqual(before);
  });

  it('never writes to stdout (stdout is the protocol channel)', async () => {
    const stdout = vi.spyOn(process.stdout, 'write');
    try {
      await call('get_balance', { account_id: 'acme' });
      await call('get_balance', { account_id: 'nope' });
      await call('record_usage', USAGE);
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      stdout.mockRestore();
    }
  });
});
