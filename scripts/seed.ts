/**
 * Loads the PRD scenario into the ledger the MCP server uses (METERING_DB, or <repo>/data/metering.db):
 * grant 1,000 to acme (creating it), price model-a at 2 in / 6 out per 1,000 model tokens, and
 * record evt-1 on run-17 (12,500 in / 3,000 out) → charge 43, balance 957.
 *
 *   npm run seed                 # → balance 957
 *   npm run seed -- --correct    # also correct evt-1 to 40 ("wrong rate applied") → balance 960
 *
 * Safe to rerun: every step is idempotent (idempotency IDs, event ID, unchanged rate), so a
 * second run records nothing new. This is a CLI, not the server, so it reports on stdout.
 */
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.js';
import { correct, formatTokens, getBalance, grant, recordUsage, setRate } from '../src/core/index.js';
import { closeDb, openDb } from '../src/db/index.js';

const { values } = parseArgs({ options: { correct: { type: 'boolean', default: false } } });

const config = loadConfig(process.env);
const db = openDb(config.dbPath);
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

try {
  const funded = grant(db, { accountId: 'acme', amount: '1000', reason: 'PRD seed', idempotencyId: 'seed-grant-acme' });
  say(`grant 1000 to acme: ${funded.replayed ? 'already seeded' : funded.accountCreated ? 'account created' : 'recorded'}`);

  const rate = setRate(db, { model: 'model-a', inputPricePer1k: '2', outputPricePer1k: '6' });
  say(`rate model-a 2/6: ${rate.unchanged ? 'unchanged' : `version ${rate.rate.id}`}`);

  const usage = recordUsage(db, {
    accountId: 'acme',
    eventId: 'evt-1',
    executionId: 'run-17',
    model: 'model-a',
    inputTokens: 12_500,
    outputTokens: 3_000,
  });
  say(`usage evt-1 / run-17: ${usage.replayed ? 'already recorded' : 'recorded'}, cost ${formatTokens(-usage.charge.amountMicro)}`);

  if (values.correct) {
    const fix = correct(db, {
      accountId: 'acme',
      eventId: 'evt-1',
      targetAmount: '40',
      reason: 'wrong rate applied',
      idempotencyId: 'seed-fix-evt-1',
    });
    say(`correct evt-1 to 40: ${fix.replayed ? 'already recorded' : 'recorded'}`);
  }

  const balance = getBalance(db, { accountId: 'acme' });
  say(`acme balance: ${formatTokens(balance.balanceMicro)} (ledger: ${config.dbPath})`);
} finally {
  closeDb(db);
}
