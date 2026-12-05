/**
 * Row narrowing. SQLite returns loosely typed values; these helpers prove each column's type
 * once, here, so nothing outside src/db touches an untyped row. A mismatch is a schema bug, not
 * user error, so it throws a plain Error.
 */
import type { SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite';

export type Row = Record<string, SQLOutputValue>;

export function value(row: Row, name: string): SQLOutputValue {
  if (!Object.hasOwn(row, name)) throw new Error(`Query result has no column "${name}"`);
  return row[name] ?? null;
}

export function bigintCol(row: Row, name: string): bigint {
  const v = value(row, name);
  if (typeof v !== 'bigint') throw new Error(`Column "${name}" is not an integer`);
  return v;
}

/** For sequence numbers, ids and token counts: integers that are not amounts and fit a double. */
export function intCol(row: Row, name: string): number {
  const v = bigintCol(row, name);
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error(`Column "${name}" exceeds the safe integer range`);
  }
  return Number(v);
}

export function textCol(row: Row, name: string): string {
  const v = value(row, name);
  if (typeof v !== 'string') throw new Error(`Column "${name}" is not text`);
  return v;
}

export function optTextCol(row: Row, name: string): string | null {
  return value(row, name) === null ? null : textCol(row, name);
}

export function firstRow(statement: StatementSync, ...params: SQLInputValue[]): Row | null {
  return statement.get(...params) ?? null;
}

export function requiredRow(statement: StatementSync, what: string, ...params: SQLInputValue[]): Row {
  const row = firstRow(statement, ...params);
  if (row === null) throw new Error(`${what} returned no row`);
  return row;
}
