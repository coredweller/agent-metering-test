/**
 * The public surface of the persistence layer. Code outside src/db imports only this file.
 * It deliberately does not export `reader`/`writer`: nothing outside src/db can run SQL.
 */
export { closeDb, type Db, openDb, withTransaction } from './connection.js';
export { LIMITS, TABLES, type TableName } from './schema.js';
export { type AccountRow, findAccount, insertAccountIfMissing } from './accounts.js';
export { findCurrentRate, insertRate, listCurrentRates, listRateHistory, type NewRate, type RateRow } from './rates.js';
export type { ChargeRow, CorrectableKind, CorrectionRow, EntryKind, EntryRow, GrantRow } from './entry-rows.js';
export {
  countEntries,
  type ExecutionTotals,
  findChargeByEventId,
  findEntry,
  findEntryByIdempotencyId,
  listChargesForExecution,
  listCorrectionsOf,
  listStatement,
  type StatementRow,
  sumAccount,
  sumCorrections,
  sumExecution,
} from './entry-queries.js';
export { insertCharge, insertCorrection, insertGrant, type NewCharge, type NewCorrection, type NewGrant } from './entry-inserts.js';
export { countEntriesWithoutKindRow, tableCounts } from './integrity.js';
