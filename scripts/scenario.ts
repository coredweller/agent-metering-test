/**
 * Replays the PRD journeys through the REAL MCP server: it spawns `src/mcp/server.ts` over stdio
 * against a fresh temp ledger and drives it with an SDK client, as an assistant would.
 *
 *   npm run scenario
 *
 * Prints each call and its result, then the statement and balance after each journey. Every
 * expected value is checked; the process exits 1 if any check fails. An end-to-end smoke check,
 * not a replacement for the Vitest suites.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { CallToolResult } from '@modelcontextprotocol/server';

const SERVER = fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url));
const ACME = 'acme';
const EVT_1 = {
  account_id: ACME,
  event_id: 'evt-1',
  execution_id: 'run-17',
  model: 'model-a',
  input_tokens: 12_500,
  output_tokens: 3_000,
};

type Args = Record<string, unknown>;
type Data = Record<string, unknown>;

const failures: string[] = [];
const say = (line = ''): void => {
  process.stdout.write(`${line}\n`);
};

function textOf(result: CallToolResult): string {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

function isData(value: unknown): value is Data {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function check(label: string, actual: unknown, expected: unknown): void {
  const ok = isDeepStrictEqual(actual, expected);
  say(`    ${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(actual)}${ok ? '' : ` (expected ${JSON.stringify(expected)})`}`);
  if (!ok) failures.push(`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

function heading(title: string): void {
  say();
  say(`== ${title}`);
}

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'metering-scenario-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', SERVER],
    env: { ...getDefaultEnvironment(), METERING_DB: join(dir, 'ledger.db'), LOG_LEVEL: 'warn' },
    stderr: 'inherit',
  });
  const client = new Client({ name: 'prd-scenario', version: '0.0.0' });

  /**
   * Calls a tool, prints the call and the human summary of its result (the text before the JSON
   * copy of structuredContent), and returns the structured data, or the error text on an error.
   */
  const call = async (tool: string, args: Args): Promise<{ data: Data; error: string | null }> => {
    say(`  > ${tool} ${JSON.stringify(args)}`);
    const result = await client.callTool({ name: tool, arguments: args });
    const text = textOf(result);
    const summary = text.split('\n\n{')[0] ?? text;
    say(`    ${summary.split('\n').join('\n    ')}`);
    const data = isData(result.structuredContent) ? result.structuredContent : {};
    return { data, error: result.isError === true ? text : null };
  };

  /** Calls a tool that must be rejected and checks the error code that starts its text. */
  const expectError = async (label: string, tool: string, args: Args, code: string): Promise<void> => {
    const { error } = await call(tool, args);
    check(`${label} → error code`, error?.split(':')[0] ?? null, code);
  };

  const showLedger = async (accountId: string, balance: string): Promise<void> => {
    say('  -- statement afterwards');
    const statement = await call('get_statement', { account_id: accountId });
    check('statement balance', statement.data['balance'], balance);
  };

  try {
    await client.connect(transport);
    say(`Connected to ${client.getServerVersion()?.name ?? 'server'} over stdio (fresh ledger in ${dir})`);

    heading('1. Operator: the first grant creates the account (UC-01, FR-01, D16)');
    const funded = await call('grant', { account_id: ACME, amount: '1000', reason: 'initial funding', idempotency_id: 'fund-acme-1' });
    check('account created', funded.data['account_created'], true);
    check('balance', funded.data['balance'], '1000');
    await expectError('0 grant to a new account', 'grant', { account_id: 'new-co', amount: '0' }, 'INVALID_INPUT');
    await expectError('…and it created no account', 'get_balance', { account_id: 'new-co' }, 'ACCOUNT_NOT_FOUND');
    await showLedger(ACME, '1000');

    heading('2. Operator: set the rate for model-a to 2 in / 6 out per 1,000 (FR-02)');
    const rate = await call('set_rate', { model: 'model-a', input_price_per_1k: '2', output_price_per_1k: '6' });
    check('rate recorded', rate.error, null);

    heading('3. Runtime: record usage, retry, conflict, no rate (FR-03, D6, D7)');
    const usage = await call('record_usage', EVT_1);
    check('cost (25 + 18)', usage.data['cost'], '43');
    check('balance', usage.data['balance'], '957');
    const retry = await call('record_usage', EVT_1);
    check('identical retry replayed', retry.data['replayed'], true);
    check('balance after retry', retry.data['balance'], '957');
    await expectError('same event ID, different payload', 'record_usage', { ...EVT_1, output_tokens: 3_001 }, 'CONFLICT');
    await expectError('unpriced model', 'record_usage', { ...EVT_1, event_id: 'evt-2', model: 'model-z' }, 'NO_RATE');
    await showLedger(ACME, '957');

    heading('4. Owner: "why did our balance drop after run-17?" (FR-06)');
    const explained = await call('explain_execution', { account_id: ACME, execution_id: 'run-17' });
    check('run-17 effective cost', explained.data['effective_cost'], '43');
    await expectError('unknown execution', 'explain_execution', { account_id: ACME, execution_id: 'run-99' }, 'ENTRY_NOT_FOUND');
    await expectError('unknown account', 'get_balance', { account_id: 'globex' }, 'ACCOUNT_NOT_FOUND');

    heading('5. Operator: correct evt-1 to 40, "wrong rate applied" (FR-05, D8)');
    const fix = await call('correct', {
      account_id: ACME,
      event_id: 'evt-1',
      target_amount: '40',
      reason: 'wrong rate applied',
      idempotency_id: 'fix-evt-1',
    });
    check('balance', fix.data['balance'], '960');
    const statement = await call('get_statement', { account_id: ACME });
    const rawLines: unknown = statement.data['lines'];
    const lines = Array.isArray(rawLines) ? rawLines.filter(isData) : [];
    check(
      'statement lines (kind, amount, reason)',
      lines.map((line) => [line['kind'], line['amount'], line['reason'] ?? null]),
      [
        ['grant', '+1000', 'initial funding'],
        ['charge', '-43', null],
        ['correction', '+3', 'wrong rate applied'],
      ],
    );
    check('statement balance', statement.data['balance'], '960');
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }

  say();
  if (failures.length === 0) {
    say('Scenario passed: every PRD journey matched.');
  } else {
    say(`Scenario FAILED: ${failures.length} check(s) did not match:`);
    for (const failure of failures) say(`  - ${failure}`);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`scenario crashed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
});
