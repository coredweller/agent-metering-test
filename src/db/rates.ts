import { type Db, reader, writer } from './connection.js';
import { bigintCol, firstRow, intCol, requiredRow, type Row, textCol } from './rows.js';

/** One rate version. A new price for a model is a new row; the highest id is current (D5). */
export interface RateRow {
  readonly id: number;
  readonly model: string;
  readonly inputMicroPer1k: bigint;
  readonly outputMicroPer1k: bigint;
  readonly createdAt: string;
}

export const RATE_COLUMNS = 'id, model, input_micro_per_1k, output_micro_per_1k, created_at';

export function toRateRow(row: Row): RateRow {
  return {
    id: intCol(row, 'id'),
    model: textCol(row, 'model'),
    inputMicroPer1k: bigintCol(row, 'input_micro_per_1k'),
    outputMicroPer1k: bigintCol(row, 'output_micro_per_1k'),
    createdAt: textCol(row, 'created_at'),
  };
}

export interface NewRate {
  readonly model: string;
  readonly inputMicroPer1k: bigint;
  readonly outputMicroPer1k: bigint;
}

export function insertRate(db: Db, rate: NewRate): RateRow {
  const row = requiredRow(
    writer(
      db,
      `INSERT INTO rates (model, input_micro_per_1k, output_micro_per_1k) VALUES (?, ?, ?) RETURNING ${RATE_COLUMNS}`,
    ),
    'INSERT INTO rates',
    rate.model,
    rate.inputMicroPer1k,
    rate.outputMicroPer1k,
  );
  return toRateRow(row);
}

export function findCurrentRate(db: Db, model: string): RateRow | null {
  const row = firstRow(reader(db, `SELECT ${RATE_COLUMNS} FROM rates WHERE model = ? ORDER BY id DESC LIMIT 1`), model);
  return row === null ? null : toRateRow(row);
}

export function listCurrentRates(db: Db): RateRow[] {
  return reader(
    db,
    `SELECT ${RATE_COLUMNS} FROM rates WHERE id IN (SELECT MAX(id) FROM rates GROUP BY model) ORDER BY model`,
  )
    .all()
    .map(toRateRow);
}

export function listRateHistory(db: Db, model: string): RateRow[] {
  return reader(db, `SELECT ${RATE_COLUMNS} FROM rates WHERE model = ? ORDER BY id`).all(model).map(toRateRow);
}
