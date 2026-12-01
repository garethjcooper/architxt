import { stmt } from '../../cache.js';
import { dbExec } from '../../utils/db-helpers.js';

const TABLE = 'mcp_tool_calls';
// Cap the trace table so it can't grow unbounded on a long-running server.
const MAX_ROWS = 5000;

/**
 * Record one MCP tool call for the trace. Never throws — tracing must not
 * break request handling.
 * @param {Object} db - Database connection
 * @param {Object} row
 * @param {string} row.method - MCP method (tools/call, tools/list, ...)
 * @param {string} row.tool - tool or resource name
 * @param {string[]} [row.argKeys] - argument names only (never values)
 * @param {string} [row.preview] - short preview of the question/args (<=160 chars)
 * @param {Object} [row.params] - scalar query params (budget/mode/max_tokens/limit/...) as JSON
 * @param {string} [row.budget]
 * @param {string} [row.mode] - ask mode (shallow|deep)
 * @param {number} [row.maxTokens]
 * @param {number} [row.durationMs]
 * @param {number} [row.status] - HTTP status
 * @param {boolean} [row.isError]
 * @param {number} [row.resultBytes]
 * @param {string} [row.resultPreview] - short preview of the result payload (<=400 chars)
 * @param {string} [row.operationId]
 * @param {string} [row.client] - caller identity from the x-architxt-client header (or _meta vendor key)
 */
export const recordToolCall = (db, row) => dbExec(() => {
  // mtc_ts has a CURRENT_TIMESTAMP default (second precision); write an explicit
  // ms-precision ISO timestamp so the monitoring UI can show sub-second times.
  const ts = row.ts ?? new Date().toISOString();
  stmt(db, `INSERT INTO ${TABLE}
    (mtc_ts, mtc_method, mtc_tool, mtc_arg_keys, mtc_preview, mtc_params, mtc_budget, mtc_mode, mtc_max_tokens, mtc_duration_ms, mtc_status, mtc_is_error, mtc_result_bytes, mtc_result_preview, mtc_operation_id, mtc_client)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    ts,
    row.method ?? '',
    row.tool ?? '',
    row.argKeys ? JSON.stringify(row.argKeys) : null,
    row.preview ?? null,
    row.params ? JSON.stringify(row.params) : null,
    row.budget ?? null,
    row.mode ?? null,
    row.maxTokens ?? null,
    row.durationMs ?? null,
    row.status ?? null,
    row.isError ? 1 : 0,
    row.resultBytes ?? null,
    row.resultPreview ?? null,
    row.operationId ?? null,
    row.client ?? null,
  );
  // Enforce the cap: delete everything beyond the newest MAX_ROWS.
  stmt(db, `DELETE FROM ${TABLE} WHERE mtc_id NOT IN (
    SELECT mtc_id FROM ${TABLE} ORDER BY mtc_id DESC LIMIT ?
  )`).run(MAX_ROWS);
  return true;
}, 'mcp-trace.record');

/**
 * Best-effort record that never throws — tracing must not break request handling.
 * @param {Object} db
 * @param {Object} row - see recordToolCall
 */
export const traceToolCall = (db, row) => {
  try {
    recordToolCall(db, row);
  } catch { /* never break the request for tracing */ }
};

/**
 * Delete all trace rows. Returns the number of rows removed.
 * @param {Object} db
 */
export const clearToolCalls = (db) => dbExec(() => {
  const r = stmt(db, `DELETE FROM ${TABLE}`).run();
  return { cleared: r.changes ?? 0 };
}, 'mcp-trace.clear');

/**
 * List recent MCP tool calls, newest first.
 * @param {Object} db
 * @param {{limit?: number, tool?: string, method?: string, client?: string}} [opts]
 */
export const listToolCalls = (db, opts = {}) => dbExec(() => {
  const limit = Math.min(Math.max(parseInt(opts.limit ?? 200, 10) || 200, 1), 500);
  let sql = `SELECT * FROM ${TABLE}`;
  const where = [];
  const params = [];
  if (opts.tool) { where.push('mtc_tool = ?'); params.push(opts.tool); }
  if (opts.method) { where.push('mtc_method = ?'); params.push(opts.method); }
  if (opts.client) { where.push('mtc_client = ?'); params.push(opts.client); }
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ` ORDER BY mtc_id DESC LIMIT ?`;
  params.push(limit);
  return stmt(db, sql).all(...params);
}, 'mcp-trace.list');
