/**
 * MCP smoke test (FR-06): a real SDK client talks to the real server over the in-memory
 * transport, so tool registration, schemas, error mapping and presentation are all exercised.
 */
import { Client } from '@modelcontextprotocol/client';
import { type CallToolResult, InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb, tableCounts } from '../src/db/index.js';
import { logger } from '../src/logger.js';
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
    ['correct', { account_id: 'acme', entry_seq: 99, target_amount: '1', reason: 'x' }, 'ENTRY_NOT_FOUND', 'no entry 99'],
    ['correct', { account_id: 'acme', event_id: 'evt-9', target_amount: '1', reason: 'x' }, 'ENTRY_NOT_FOUND', '"evt-9"'],
  ])('%s %o says clearly that it does not exist, and records nothing', async (tool, args, code, detail) => {
    const before = tableCounts(db());

    const result = await call(tool, args);

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(new RegExp(`^${code}: `));
    expect(text(result)).toContain(detail);
    expect(result.structuredContent).toBeUndefined();
    expect(tableCounts(db())).toEqual(before);
  });

  it('correct: correcting a correction is CANNOT_CORRECT_CORRECTION and records nothing', async () => {
    await call('correct', { account_id: 'acme', event_id: 'evt-1', target_amount: '40', reason: 'wrong rate applied' });
    const before = tableCounts(db());

    const result = await call('correct', { account_id: 'acme', entry_seq: 3, target_amount: '0', reason: 'undo' });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^CANNOT_CORRECT_CORRECTION: Entry 3 is itself a correction/);
    expect(tableCounts(db())).toEqual(before);
  });

  it('an unexpected error is INTERNAL_ERROR with no internals, logged under err', async () => {
    const logged = vi.spyOn(logger, 'error');
    try {
      closeDb(db()); // every tool call now fails inside src/db with a plain Error

      const result = await call('get_balance', { account_id: 'acme' });

      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/^INTERNAL_ERROR: /);
      expect(text(result)).not.toMatch(/closed|openDb|Error:|\bat\s/);
      expect(logged).toHaveBeenCalledWith('tool failed unexpectedly', { tool: 'get_balance', err: expect.any(Error) });
    } finally {
      logged.mockRestore();
    }
  });

  it('grant: creates a new account, then adds to it; record_usage past the balance reports overdrawn', async () => {
    const created = await call('grant', { account_id: 'globex', amount: '10', reason: 'trial', idempotency_id: 'g-1' });
    expect(created.isError).toBeFalsy();
    expect(created.structuredContent).toMatchObject({
      account_id: 'globex',
      account_created: true,
      replayed: false,
      entry: { kind: 'grant', amount: '+10', reason: 'trial' },
      balance: '10',
      overdrawn: false,
    });

    const replay = await call('grant', { account_id: 'globex', amount: '10', reason: 'trial', idempotency_id: 'g-1' });
    expect(replay.structuredContent).toMatchObject({ account_created: false, replayed: true, balance: '10' });

    const usage = await call('record_usage', { ...USAGE, account_id: 'globex' });
    expect(usage.structuredContent).toMatchObject({ cost: '43', balance: '-33', overdrawn: true });
    expect(text(usage)).toContain('Balance: -33 (overdrawn).');
  });

  it('set_rate and list_rates: a new version, an unchanged repeat, current rates and the history', async () => {
    const changed = await call('set_rate', { model: 'model-a', input_price_per_1k: '3', output_price_per_1k: '7' });
    expect(changed.structuredContent).toMatchObject({
      rate: { rate_id: 2, model: 'model-a', input_price_per_1k: '3', output_price_per_1k: '7' },
      previous: { rate_id: 1, input_price_per_1k: '2', output_price_per_1k: '6' },
      unchanged: false,
    });

    const again = await call('set_rate', { model: 'model-a', input_price_per_1k: '3', output_price_per_1k: '7' });
    expect(again.structuredContent).toMatchObject({ rate: { rate_id: 2 }, unchanged: true });

    const added = await call('set_rate', { model: 'model-b', input_price_per_1k: '0.125', output_price_per_1k: '1' });
    expect(added.structuredContent).toMatchObject({ rate: { rate_id: 3, model: 'model-b' }, previous: null, unchanged: false });

    const current = await call('list_rates', {});
    expect(current.structuredContent).toMatchObject({
      scope: 'current',
      rates: [
        { rate_id: 2, model: 'model-a' },
        { rate_id: 3, model: 'model-b' },
      ],
    });

    const history = await call('list_rates', { model: 'model-a' });
    expect(history.structuredContent).toMatchObject({ scope: 'history', rates: [{ rate_id: 1 }, { rate_id: 2 }] });
  });

  it('get_statement pages with has_more and next_offset', async () => {
    const first = await call('get_statement', { account_id: 'acme', limit: 1 });
    expect(first.structuredContent).toMatchObject({
      total: 2,
      count: 1,
      limit: 1,
      offset: 0,
      has_more: true,
      next_offset: 1,
      lines: [{ seq: 1, kind: 'grant', balance_after: '1000' }],
    });
    expect(text(first)).toContain('Entries 1–1 of 2; more from offset 1.');

    const last = await call('get_statement', { account_id: 'acme', limit: 1, offset: 1 });
    expect(last.structuredContent).toMatchObject({
      count: 1,
      has_more: false,
      next_offset: null,
      lines: [{ seq: 2, kind: 'charge', balance_after: '957' }],
    });

    const past = await call('get_statement', { account_id: 'acme', offset: 5 });
    expect(past.structuredContent).toMatchObject({ total: 2, count: 0, has_more: false, next_offset: null, lines: [] });
  });

  it('explain_execution pages its events while the costs cover the whole execution', async () => {
    await call('record_usage', { ...USAGE, event_id: 'evt-2', input_tokens: 1_000, output_tokens: 1_000 }); // 2 + 6 = 8

    const first = await call('explain_execution', { account_id: 'acme', execution_id: 'run-17', limit: 1 });
    expect(first.structuredContent).toMatchObject({
      original_cost: '51',
      effective_cost: '51',
      total: 2,
      count: 1,
      has_more: true,
      next_offset: 1,
      charges: [{ entry: { event_id: 'evt-1' } }],
    });

    const second = await call('explain_execution', { account_id: 'acme', execution_id: 'run-17', limit: 1, offset: 1 });
    expect(second.structuredContent).toMatchObject({
      original_cost: '51',
      has_more: false,
      next_offset: null,
      charges: [{ entry: { event_id: 'evt-2' }, original_cost: '8' }],
    });
  });

  it.each([
    ['get_statement', { account_id: 'acme', limit: 101 }],
    ['get_statement', { account_id: 'acme', limit: 0 }],
    ['explain_execution', { account_id: 'acme', execution_id: 'run-17', limit: 101 }],
    ['explain_execution', { account_id: 'acme', execution_id: 'run-17', offset: -1 }],
  ])('%s rejects page %o', async (tool, args) => {
    const result = await call(tool, args);
    expect(result.isError).toBe(true);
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
