import { stmt } from '../../cache.js';
import { dbExec } from '../../utils/db-helpers.js';
import { getActorContext } from './with-change-history.js';

const TABLE = 'change_log';

// PK column for each history-tracked table (matches with-change-history.js).
const PK_COLUMNS = {
  entities: 'ent_id',
  views: 'view_id',
  view_groups: 'vgrp_id',
  entity_relations: 'erel_id',
  documents: 'doc_id',
  contexts: 'ctxt_id',
};
// Cap the log so it can't grow unbounded on a long-running server.
const MAX_ROWS = 20000;

const VALID_OPS = new Set(['insert', 'update', 'delete', 'undo']);
const VALID_ACTORS = new Set(['ui', 'mcp', 'sync', 'system']);

/**
 * Append one row-level change to the change log. Never throws — history
 * must not break the write it describes.
 *
 * @param {Object} db - Database connection
 * @param {Object} entry
 * @param {string} entry.table - source table name ('entities', 'views', ...)
 * @param {string|number} entry.rowId - primary key of the changed row
 * @param {'insert'|'update'|'delete'|'undo'} entry.op
 * @param {Object} [entry.before] - row state before (null for insert)
 * @param {Object} [entry.after] - row state after (null for delete)
 * @param {Object} [ctx]
 * @param {'ui'|'mcp'|'sync'|'system'} [ctx.actor='system']
 * @param {string} [ctx.actorRef] - mtc_id for mcp, request id for ui
 * @param {string} [ctx.batch] - groups multi-row ops into one undo unit
 * @param {number} [ctx.undoneBy] - ch_id this row undoes
 * @returns {{success: true, data: number} | {success: false, error: string}}
 */
export const recordChange = (db, entry, ctx = {}) => dbExec(() => {
  if (!entry || typeof entry.table !== 'string' || !entry.table) {
    throw new Error('recordChange: table is required');
  }
  if (entry.rowId === undefined || entry.rowId === null || entry.rowId === '') {
    throw new Error('recordChange: rowId is required');
  }
  if (!VALID_OPS.has(entry.op)) {
    throw new Error(`recordChange: invalid op '${entry.op}'`);
  }
  const actor = ctx.actor ?? 'system';
  if (!VALID_ACTORS.has(actor)) {
    throw new Error(`recordChange: invalid actor '${actor}'`);
  }
  const info = stmt(db, `INSERT INTO ${TABLE}
    (ch_ts, ch_table, ch_row_id, ch_op, ch_before, ch_after, ch_actor, ch_actor_ref, ch_batch, ch_undone_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    new Date().toISOString(),
    entry.table,
    String(entry.rowId),
    entry.op,
    entry.before != null ? JSON.stringify(entry.before) : null,
    entry.after != null ? JSON.stringify(entry.after) : null,
    actor,
    ctx.actorRef != null ? String(ctx.actorRef) : null,
    ctx.batch != null ? String(ctx.batch) : null,
    ctx.undoneBy ?? null,
  );
  // Enforce the cap: delete everything beyond the newest MAX_ROWS.
  stmt(db, `DELETE FROM ${TABLE} WHERE ch_id NOT IN (
    SELECT ch_id FROM ${TABLE} ORDER BY ch_id DESC LIMIT ?
  )`).run(MAX_ROWS);
  return Number(info.lastInsertRowid);
}, 'change-log.record');

/**
 * List change-log rows, newest first. All filters optional.
 * @param {Object} db
 * @param {Object} [opts]
 * @param {string} [opts.table]
 * @param {string} [opts.rowId]
 * @param {string} [opts.actor]
 * @param {string} [opts.batch]
 * @param {number} [opts.limit=100]
 * @param {number} [opts.offset=0]
 */
export const listChanges = (db, opts = {}) => dbExec(() => {
  const clauses = [];
  const args = [];
  if (opts.table) { clauses.push('ch_table = ?'); args.push(opts.table); }
  if (opts.rowId != null) { clauses.push('ch_row_id = ?'); args.push(String(opts.rowId)); }
  if (opts.actor) { clauses.push('ch_actor = ?'); args.push(opts.actor); }
  if (opts.batch != null) { clauses.push('ch_batch = ?'); args.push(String(opts.batch)); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(Math.max(parseInt(opts.limit ?? 100, 10) || 100, 1), 500);
  const offset = Math.max(parseInt(opts.offset ?? 0, 10) || 0, 0);
  const rows = stmt(db, `SELECT * FROM ${TABLE} ${where} ORDER BY ch_id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset);
  return rows.map((r) => ({
    ...r,
    ch_before: r.ch_before ? JSON.parse(r.ch_before) : null,
    ch_after: r.ch_after ? JSON.parse(r.ch_after) : null,
  }));
}, 'change-log.list');

/**
 * Get one change-log row by id, with parsed before/after.
 */
export const getChange = (db, chId) => dbExec(() => {
  const row = stmt(db, `SELECT * FROM ${TABLE} WHERE ch_id = ?`).get(parseInt(chId, 10));
  if (!row) return null;
  return {
    ...row,
    ch_before: row.ch_before ? JSON.parse(row.ch_before) : null,
    ch_after: row.ch_after ? JSON.parse(row.ch_after) : null,
  };
}, 'change-log.get');

/**
 * Mark a change as undone by another change row.
 */
export const markUndone = (db, chId, undoneBy) => dbExec(() => {
  const info = stmt(db, `UPDATE ${TABLE} SET ch_undone_by = ? WHERE ch_id = ?`)
    .run(parseInt(undoneBy, 10), parseInt(chId, 10));
  return info.changes > 0;
}, 'change-log.markUndone');

/**
 * Undo a change: restore the row state captured in ch_before (or delete the
 * row for an insert), then append an op='undo' row and mark the original as
 * undone. The log itself is never rewritten — undo is just another append.
 *
 * @param {Object} db
 * @param {number} chId - the change row to undo
 * @param {Object} [ctx] - actor context for the undo row (defaults via getActorContext)
 * @returns {{success: true, data: {undone: number, undoChangeId: number}}} | {success: false, error: string}
 */
export const undoChange = (db, chId, ctx) => dbExec(() => {
  const id = parseInt(chId, 10);
  if (!Number.isInteger(id)) throw new Error('chId must be an integer');
  const row = stmt(db, `SELECT * FROM ${TABLE} WHERE ch_id = ?`).get(id);
  if (!row) throw new Error(`Change not found: ${chId}`);
  if (row.ch_op === 'undo') throw new Error('Cannot undo an undo row');
  if (row.ch_undone_by != null) throw new Error(`Change ${id} has already been undone (by ${row.ch_undone_by})`);

  const pk = PK_COLUMNS[row.ch_table];
  if (!pk) throw new Error(`No PK mapping for table '${row.ch_table}' — cannot undo`);
  const before = row.ch_before ? JSON.parse(row.ch_before) : null;

  const tx = db.transaction(() => {
    if (row.ch_op === 'insert') {
      // Undo an insert = delete the row.
      stmt(db, `DELETE FROM ${row.ch_table} WHERE ${pk} = ?`).run(row.ch_row_id);
    } else if (row.ch_op === 'delete') {
      // Undo a delete = re-insert ch_before.
      if (!before) throw new Error(`Change ${id} has no before-state to restore`);
      const cols = Object.keys(before);
      const placeholders = cols.map(() => '?').join(', ');
      stmt(db, `INSERT INTO ${row.ch_table} (${cols.join(', ')}) VALUES (${placeholders})`)
        .run(...cols.map((c) => before[c]));
    } else {
      // Undo an update = restore ch_before over the current row.
      if (!before) throw new Error(`Change ${id} has no before-state to restore`);
      const cols = Object.keys(before).filter((c) => c !== pk);
      const setClause = cols.map((c) => `${c} = ?`).join(', ');
      stmt(db, `UPDATE ${row.ch_table} SET ${setClause} WHERE ${pk} = ?`)
        .run(...cols.map((c) => before[c]), row.ch_row_id);
    }
    const context = ctx ?? getActorContext() ?? {};
    const undoId = recordChange(db, {
      table: row.ch_table,
      rowId: row.ch_row_id,
      op: 'undo',
      before: null,
      after: row.ch_op === 'delete' ? before : (row.ch_op === 'insert' ? null : before),
    }, { ...context, undoneBy: id });
    if (undoId?.success) {
      markUndone(db, id, undoId.data);
      return undoId.data;
    }
    throw new Error(`Failed to append undo row: ${undoId?.error ?? 'unknown'}`);
  });
  const undoChangeId = tx();
  return { undone: id, undoChangeId };
}, 'change-log.undo');
