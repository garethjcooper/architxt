import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import { requireInt, dbExec } from '../../utils/db-helpers.js';

const TABLE = 'pending_operations';
const PK = 'pop_id';
const JSON_FIELDS = [];

// Base operations (use sparingly — prefer curated list below)
const base = createBaseCrud(TABLE, PK, JSON_FIELDS);
export const getPendingOperation = base.get;
export const deletePendingOperation = base.del;

/**
 * Create a pending operation record after initiating an async Hindsight operation.
 * @param {Object} db - Database connection
 * @param {Object} data - Operation fields (DB column names)
 *   pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id, pop_ext_id, pop_action, pop_status
 * @returns {{success: boolean, data?: number, error?: string, code?: string}} pop_id on success
 */
export const createPendingOperation = (db, data) => dbExec(() => {
  const cols = [
    'pop_operation_id', 'pop_server_id', 'pop_bank_id', 'pop_doc_id',
    'pop_rs_id', 'pop_rstep_id', 'pop_ext_id', 'pop_action', 'pop_status'
  ];
  const placeholders = cols.map(() => '?').join(',');
  const sql = `INSERT INTO ${TABLE} (${cols.join(',')}) VALUES (${placeholders})`;
  const values = [
    data.pop_operation_id,
    requireInt('pop_server_id', data.pop_server_id),
    data.pop_bank_id,
    data.pop_doc_id == null ? null : requireInt('pop_doc_id', data.pop_doc_id),
    data.pop_rs_id == null ? null : requireInt('pop_rs_id', data.pop_rs_id),
    data.pop_rstep_id == null ? null : requireInt('pop_rstep_id', data.pop_rstep_id),
    data.pop_ext_id || null,
    data.pop_action || 'push',
    data.pop_status || 'pending',
  ];
  const result = stmt(db, sql).run(...values);
  return result.lastInsertRowid;
}, `${TABLE}.create`);

/**
 * Fetch all active pending operations for the Hindsight poll daemon.
 * Excludes terminal statuses so the daemon only polls operations that may still change.
 * @param {Object} db
 * @returns {{success: boolean, data?: Array, error?: string, code?: string}}
 */
export const getPendingOperationsForPoll = (db) => dbExec(() => {
  const sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id,
           pop_ext_id, pop_action, pop_status, pop_error_message,
           pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE pop_status NOT IN ('completed', 'failed', 'acknowledged')
    ORDER BY pop_created_at DESC
  `;
  return stmt(db, sql).all();
}, `${TABLE}.getForPoll`);

/**
 * List ALL pending operations across all servers/banks, excluding acknowledged.
 * Used by the global status indicator in the top bar.
 * @param {Object} db
 * @returns {{success: boolean, data?: Array, error?: string, code?: string}}
 */
export const listAllPending = (db) => dbExec(() => {
  const sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id,
           pop_rs_id, pop_rstep_id, pop_ext_id, pop_action, pop_status, pop_error_message,
           pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE pop_status NOT IN ('completed', 'failed', 'acknowledged')
    ORDER BY pop_created_at DESC
  `;
  return stmt(db, sql).all();
}, `${TABLE}.listAllPending`);

/**
 * List pending operations for a specific server + bank, excluding acknowledged.
 * Ordered by most recent first.
 * @param {Object} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {boolean} [includeTerminal] - if true, also include completed/failed ops from the last 15 minutes
 * @returns {{success: boolean, data?: Array, error?: string, code?: string}}
 */
export const listPendingByServerBank = (db, serverId, bankId, includeTerminal = false) => dbExec(() => {
  let sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id,
           pop_rs_id, pop_rstep_id, pop_ext_id, pop_action, pop_status, pop_error_message,
           pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE pop_server_id = ? AND pop_bank_id = ?
  `;
  if (!includeTerminal) {
    sql += ` AND pop_status NOT IN ('completed', 'failed', 'acknowledged')`;
  } else {
    sql += ` AND (pop_status NOT IN ('completed', 'failed', 'acknowledged') OR pop_updated_at > datetime('now', '-15 minutes'))`;
  }
  sql += ` ORDER BY pop_created_at DESC`;
  return stmt(db, sql).all(requireInt('pop_server_id', serverId), bankId);
}, `${TABLE}.listPendingByServerBank`);

/**
 * Update operation status (and optional error message) after polling Hindsight.
 * @param {Object} db
 * @param {number} id - pop_id (NOT operation_id)
 * @param {Object} data - { pop_status, pop_error_message }
 * @returns {{success: boolean, data?: boolean, error?: string, code?: string}}
 */
export const updatePendingOperationStatus = (db, id, data) => dbExec(() => {
  const status = data.pop_status;
  if (!status) throw new Error('Internal: pop_status is required');
  const errorMsg = data.pop_error_message;

  let setClause = 'pop_status = ?';
  let values = [status];

  if (errorMsg !== undefined) {
    setClause += ', pop_error_message = ?';
    values.push(errorMsg);
  }

  const sql = `UPDATE ${TABLE} SET ${setClause}, pop_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ?`;
  values.push(requireInt('pop_id', id));

  const result = stmt(db, sql).run(...values);
  return result.changes > 0;
}, `${TABLE}.updateStatus`);

/**
 * Set an operation terminal with its result payload (fire-and-track MCP ops).
 * @param {Object} db
 * @param {number} id - pop_id
 * @param {'completed'|'failed'} status
 * @param {Object} [result] - stored as JSON in pop_result (completed only)
 * @param {string} [errorMsg] - stored in pop_error_message (failed only)
 */
export const settlePendingOperation = (db, id, status, { result, errorMsg } = {}) => dbExec(() => {
  if (status !== 'completed' && status !== 'failed') throw new Error('Internal: status must be completed|failed');
  const sql = `UPDATE ${TABLE} SET pop_status = ?, pop_result = ?, pop_error_message = ?, pop_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ?`;
  const res = stmt(db, sql).run(status, result != null ? JSON.stringify(result) : null, errorMsg ?? null, requireInt('pop_id', id));
  return res.changes > 0;
}, `${TABLE}.settle`);

/**
 * Find a pending operation by its operation_id, including pop_result.
 * Used by the MCP get_operation polling tool.
 * @param {Object} db
 * @param {string} operationId
 */
export const findByOperationIdFull = (db, operationId) => dbExec(() => {
  const sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id,
           pop_rs_id, pop_rstep_id, pop_ext_id, pop_action, pop_status,
           pop_error_message, pop_result, pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE pop_operation_id = ?
    LIMIT 1
  `;
  const row = stmt(db, sql).get(operationId);
  if (!row) return null;
  if (row.pop_result && typeof row.pop_result === 'string') {
    try { row.pop_result = JSON.parse(row.pop_result); } catch { /* leave as string */ }
  }
  return row;
}, `${TABLE}.findByOperationIdFull`);

/**
 * Fetch one operation by pop_id including result (for MCP get_operation polling).
 * @param {Object} db
 * @param {number} id - pop_id
 */
export const getPendingOperationFull = (db, id) => dbExec(() => {
  const sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id,
           pop_rs_id, pop_rstep_id, pop_ext_id, pop_action, pop_status,
           pop_error_message, pop_result, pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE ${PK} = ?
    LIMIT 1
  `;
  const row = stmt(db, sql).get(requireInt('pop_id', id));
  if (!row) return null;
  if (row.pop_result && typeof row.pop_result === 'string') {
    try { row.pop_result = JSON.parse(row.pop_result); } catch { /* leave as string */ }
  }
  return row;
}, `${TABLE}.getFull`);

/**
 * List recent operations for a server+bank (MCP list_operations), newest first,
 * optionally restricted to MCP-originated actions.
 * @param {Object} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {{limit?: number, actionPrefix?: string}} [options]
 */
export const listPendingOperations = (db, serverId, bankId, options = {}) => dbExec(() => {
  const { limit = 20, actionPrefix } = options;
  const conditions = ['pop_server_id = ?', 'pop_bank_id = ?'];
  const values = [requireInt('pop_server_id', serverId), bankId];
  if (actionPrefix) {
    conditions.push('pop_action LIKE ?');
    values.push(`${actionPrefix}%`);
  }
  const sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_ext_id,
           pop_action, pop_status, pop_error_message, pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE ${conditions.join(' AND ')}
    ORDER BY pop_created_at DESC
    LIMIT ?
  `;
  values.push(requireInt('limit', limit));
  return stmt(db, sql).all(...values);
}, `${TABLE}.list`);

/**
 * Update the pending operation tied to a research step.
 * Used by local async research runners to mirror step completion/failure
 * into the global Hindsight operation indicator.
 * @param {Object} db
 * @param {number} rstepId
 * @param {Object} data - { pop_status, pop_error_message }
 * @returns {{success: boolean, data?: boolean, error?: string, code?: string}}
 */
export const updatePendingOperationStatusByResearchStep = (db, rstepId, data) => dbExec(() => {
  const status = data.pop_status;
  if (!status) throw new Error('Internal: pop_status is required');
  const errorMsg = data.pop_error_message;

  let setClause = 'pop_status = ?';
  let values = [status];

  if (errorMsg !== undefined) {
    setClause += ', pop_error_message = ?';
    values.push(errorMsg);
  }

  const sql = `UPDATE ${TABLE} SET ${setClause}, pop_updated_at = CURRENT_TIMESTAMP WHERE pop_rstep_id = ?`;
  values.push(requireInt('rstepId', rstepId));

  const result = stmt(db, sql).run(...values);
  return result.changes > 0;
}, `${TABLE}.updateStatusByResearchStep`);

/**
 * Dismiss a failed/completed operation by setting status to 'acknowledged'.
 * Removes it from active overlays on the frontend.
 * @param {Object} db
 * @param {number} id - pop_id
 * @returns {{success: boolean, data?: boolean, error?: string, code?: string}}
 */
export const dismissPendingOperation = (db, id) => dbExec(() => {
  const sql = `UPDATE ${TABLE} SET pop_status = 'acknowledged', pop_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ?`;
  const result = stmt(db, sql).run(requireInt('pop_id', id));
  return result.changes > 0;
}, `${TABLE}.dismiss`);

/**
 * Delete an acknowledged operation permanently.
 * @param {Object} db
 * @param {number} id - pop_id
 * @returns {{success: boolean, data?: boolean, error?: string, code?: string}}
 */
export const deleteAcknowledgedOperation = (db, id) => dbExec(() => {
  const sql = `DELETE FROM ${TABLE} WHERE ${PK} = ? AND pop_status = 'acknowledged'`;
  const result = stmt(db, sql).run(requireInt('pop_id', id));
  return result.changes > 0;
}, `${TABLE}.deleteAcknowledged`);

/**
 * Find a pending operation by its Hindsight operation_id.
 * @param {Object} db
 * @param {string} operationId
 * @returns {{success: boolean, data?: Object, error?: string, code?: string}}
 */
export const findByOperationId = (db, operationId) => dbExec(() => {
  const sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id,
           pop_rs_id, pop_rstep_id, pop_ext_id, pop_action, pop_status, pop_error_message,
           pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE pop_operation_id = ?
    LIMIT 1
  `;
  return stmt(db, sql).get(operationId);
}, `${TABLE}.findByOperationId`);

/**
 * List pending operations linked to a research session.
 * @param {Object} db
 * @param {number} rsId
 * @returns {Array}
 */
export const listPendingByResearchSession = (db, rsId) => dbExec(() => {
  const sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id,
           pop_rs_id, pop_rstep_id, pop_ext_id, pop_action, pop_status, pop_error_message,
           pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE pop_rs_id = ? AND pop_status NOT IN ('completed', 'failed', 'acknowledged')
    ORDER BY pop_created_at DESC
  `;
  return stmt(db, sql).all(requireInt('rsId', rsId));
}, `${TABLE}.listPendingByResearchSession`);

/**
 * List pending operations linked to a research step.
 * @param {Object} db
 * @param {number} rstepId
 * @returns {Array}
 */
export const listPendingByResearchStep = (db, rstepId) => dbExec(() => {
  const sql = `
    SELECT ${PK}, pop_operation_id, pop_server_id, pop_bank_id, pop_doc_id,
           pop_rs_id, pop_rstep_id, pop_ext_id, pop_action, pop_status, pop_error_message,
           pop_created_at, pop_updated_at
    FROM ${TABLE}
    WHERE pop_rstep_id = ? AND pop_status NOT IN ('completed', 'failed', 'acknowledged')
    ORDER BY pop_created_at DESC
  `;
  return stmt(db, sql).all(requireInt('rstepId', rstepId));
}, `${TABLE}.listPendingByResearchStep`);
