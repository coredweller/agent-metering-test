/** Builds the MCP server around an open ledger. Used by the stdio entry point and the tests. */
import { McpServer } from '@modelcontextprotocol/server';
import type { Db } from '../db/index.js';
import { INSTRUCTIONS } from './instructions.js';
import { registerFundingTools } from './tools/funding.js';
import { registerQueryTools } from './tools/queries.js';
import { registerRateTools } from './tools/rates.js';
import { registerUsageTools } from './tools/usage.js';

export const SERVER_INFO = { name: 'agent-metering', version: '0.1.0' } as const;

export function createServer(db: Db): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS, capabilities: { tools: {} } });
  registerQueryTools(server, db);
  registerFundingTools(server, db);
  registerRateTools(server, db);
  registerUsageTools(server, db);
  return server;
}
