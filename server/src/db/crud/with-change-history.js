import { AsyncLocalStorage } from 'node:async_hooks';
import { stmt } from '../../cache.js';
import { recordChange } from './change-log.js';

// Per-request actor context for change_log. The ALS is the primary channel
// (set by routes via actorContext.run); the module-level variable is a fallback
// for paths where ALS propagation is unavailable (e.g. fire-and-forget writes).
export const actorContext = new AsyncLocalStorage();
let fallbackActorContext = null;
export const setActorContext = (ctx) => { fallbackActorContext = ctx; };
export const getActorContext = () => actorContext.getStore() ?? fallbackActorContext;

// Primary-key column per history-tracked table (rowid is the fallback).
const PK_COLUMNS = {
  entities: 'ent_id',
  views: 'view_id',
  view_groups: 'vgrp_id',
  entity_relations: 'erel_id',
  documents: 'doc_id',
  contexts: 'ctxt_id',
};

const readRow = (db, table, rowId) => {
  if (rowId === null || rowId === undefined || rowId === '') return null;
  const pk = PK_COLUMNS[table];
  const sql = pk
    ? `SELECT * FROM ${table} WHERE ${pk} = ?`
    : `SELECT * FROM ${table} WHERE rowid = ?`;
  return stmt(db, sql).get(rowId) ?? null;
};

/**
 * Run a mutating write and record before/after in change_log. The wrapped
 * function's return envelope is passed through UNCHANGED ({success, data}),
 * so callers cannot tell the wrapper is there. ctx is optional; without it
 * the change is attributed to actor 'system'.
 *
 * @param {Object} db - Database connection
 * @param {Object} cfg
 * @param {string} cfg.table - source table name ('entities', 'views', ...)
 * @param {string|number} [cfg.rowId] - PK of the changed row (for insert: the new id)
 * @param {'insert'|'update'|'delete'} cfg.op
 * @param {function} cfg.write - performs the write, returns its {success, data} result
 * @param {Object} [ctx] - { actor, actorRef, batch }
 * @returns the write result, unchanged
 */
export const withChangeHistory = (db, cfg, ctx) => {
  const context = ctx ?? getActorContext() ?? {};
  try {
    const before = cfg.op === 'update' || cfg.op === 'delete' ? readRow(db, cfg.table, cfg.rowId) : null;
    const writeResult = cfg.write();
    // Inner writes signal failure as {success:false} (dbExec convention) — pass
    // through untouched and record nothing for failed writes.
    if (!writeResult || writeResult.success === false) return writeResult;
    // For inserts the PK is known only after the write (autoincrement or UUID).
    const rawId = cfg.op === 'insert' ? (cfg.rowId ?? writeResult?.data ?? writeResult) : cfg.rowId;
    const rowId = rawId === null || rawId === undefined ? null : String(rawId);
    const after = (cfg.op === 'insert' || cfg.op === 'update') && rowId !== null ? readRow(db, cfg.table, rowId) : null;
    if (rowId !== null) {
      recordChange(db, { table: cfg.table, rowId, op: cfg.op, before, after }, context);
    }
    return writeResult;
  } catch (err) {
    return { success: false, error: `change-history.wrap: ${err.message}`, code: err.code ?? 'DATABASE_ERROR' };
  }
};
