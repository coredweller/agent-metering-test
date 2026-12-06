#!/usr/bin/env node
/**
 * stdio entry point: open the ledger, serve MCP on stdin/stdout, close the ledger on shutdown.
 * stdout carries the protocol, so nothing here (or anywhere in the server) writes to it; all
 * logging goes to stderr through the shared logger.
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { loadConfig } from '../config.js';
import { closeDb, openDb } from '../db/index.js';
import { logger } from '../logger.js';
import { createServer, SERVER_INFO } from './create-server.js';

function main(): void {
  const config = loadConfig(process.env);
  const db = openDb(config.dbPath);
  const handle = serveStdio(() => createServer(db), {
    onerror: (error) => logger.error('mcp transport error', { err: error }),
  });
  logger.info('mcp server listening on stdio', { ...SERVER_INFO, dbPath: config.dbPath });

  let stopping = false;
  const shutdown = (reason: string, exit: boolean): void => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { reason });
    handle
      .close()
      .catch((error: unknown) => logger.error('error closing the mcp connection', { err: error }))
      .finally(() => {
        let code = 0;
        try {
          closeDb(db);
        } catch (error) {
          logger.error('error closing the database', { err: error });
          code = 1;
        }
        // On a signal the open stdin would keep the process alive; on stdin end it exits by itself.
        if (exit) process.exit(code);
        else process.exitCode = code;
      });
  };

  process.stdin.once('end', () => shutdown('stdin closed', false));
  process.once('SIGINT', () => shutdown('SIGINT', true));
  process.once('SIGTERM', () => shutdown('SIGTERM', true));
}

try {
  main();
} catch (error) {
  logger.error('mcp server failed to start', { err: error });
  process.exitCode = 1;
}
