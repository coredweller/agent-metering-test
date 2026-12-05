import { fileURLToPath } from 'node:url';
import * as z from 'zod';

// src/config.ts and dist/config.js sit at the same depth, so this resolves to <repo>/data in both.
const DEFAULT_DB_PATH = fileURLToPath(new URL('../data/metering.db', import.meta.url));

const EnvSchema = z.object({
  METERING_DB: z
    .string()
    .trim()
    .min(1, 'METERING_DB must not be empty when set')
    .optional()
    .describe('Path to the SQLite ledger file. Defaults to <repo>/data/metering.db'),
});

export interface Config {
  readonly dbPath: string;
}

/** Parses the environment once at startup; throws with the offending variable named. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${z.prettifyError(parsed.error)}`);
  }
  return { dbPath: parsed.data.METERING_DB ?? DEFAULT_DB_PATH };
}
