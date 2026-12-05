/**
 * The one logger for the whole process. It writes JSON lines to **stderr only**: in the MCP
 * server, stdout carries the protocol, so a stray write there corrupts the session.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 } as const;
type Level = keyof typeof LEVELS;
type LogLevel = Exclude<Level, 'silent'>;
export type LogFields = Readonly<Record<string, unknown>>;

function isLevel(value: string): value is Level {
  return Object.hasOwn(LEVELS, value);
}

function thresholdFrom(raw: string | undefined): number {
  const name = raw ?? 'info';
  if (!isLevel(name)) {
    throw new Error(`LOG_LEVEL must be one of ${Object.keys(LEVELS).join(', ')} (got "${name}")`);
  }
  return LEVELS[name];
}

const threshold = thresholdFrom(process.env['LOG_LEVEL']);

// JSON.stringify throws on bigint (every amount here is one) and drops Error fields.
function replacer(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
  return value;
}

function write(level: LogLevel, msg: string, fields: LogFields): void {
  if (LEVELS[level] < threshold) return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields }, replacer);
  process.stderr.write(`${line}\n`);
}

export const logger = {
  debug: (msg: string, fields: LogFields = {}): void => write('debug', msg, fields),
  info: (msg: string, fields: LogFields = {}): void => write('info', msg, fields),
  warn: (msg: string, fields: LogFields = {}): void => write('warn', msg, fields),
  error: (msg: string, fields: LogFields = {}): void => write('error', msg, fields),
};
