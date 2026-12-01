import { randomUUID } from 'crypto';
import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import {
  dbExec,
  requireString,
  requireInt,
} from '../../utils/db-helpers.js';

const TABLE = 'view_groups';
const PK = 'vgrp_id';

const base = createBaseCrud(TABLE, PK, [], { pkType: 'string' });

export const getViewGroup = base.get;
export const deleteViewGroup = base.del;

/**
 * List all view groups for a server/bank, ordered by name.
 */
export const listViewGroupsByBank = (db, { server_id, bank_id }) => dbExec(() => {
  const sid = requireInt('server_id', server_id);
  const bid = requireString('bank_id', bank_id);
  const rows = stmt(db, `SELECT * FROM ${TABLE}
    WHERE vgrp_server_id = ? AND vgrp_bank_id = ?
    ORDER BY vgrp_name COLLATE NOCASE ASC, vgrp_created_at ASC`).all(sid, bid);
  return rows;
}, `${TABLE}.listViewGroupsByBank`);

/**
 * Create a new view group. Returns the new group id.
 */
export const createViewGroup = (db, data) => dbExec(() => {
  requireInt('server_id', data.server_id);
  requireString('bank_id', data.bank_id);
  requireString('name', data.name);

  const id = data.vgrp_id ?? randomUUID();
  const nowIso = new Date().toISOString();

  stmt(db, `INSERT INTO ${TABLE} (
    vgrp_id, vgrp_server_id, vgrp_bank_id, vgrp_name, vgrp_description, vgrp_created_at, vgrp_updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    id,
    data.server_id,
    data.bank_id,
    data.name,
    typeof data.description === 'string' && data.description.trim() ? data.description.trim() : null,
    data.created_at ?? nowIso,
    data.updated_at ?? nowIso
  );

  return id;
}, `${TABLE}.createViewGroup`);

/**
 * Update a view group. Writable fields: vgrp_name, vgrp_description (empty
 * string clears). Returns true when the row existed, null otherwise (mirrors
 * updateView semantics).
 */
export const updateViewGroup = (db, groupId, data) => dbExec(() => {
  const id = requireString('groupId', groupId);
  const entries = Object.entries(data).filter(([key]) => key === 'vgrp_name' || key === 'vgrp_description');
  if (entries.length === 0) {
    throw new Error('No allowed fields to update');
  }
  if (data.vgrp_name !== undefined) requireString('vgrp_name', data.vgrp_name);
  const normalized = entries.map(([key, value]) => [
    key,
    key === 'vgrp_description'
      ? (typeof value === 'string' && value.trim() ? value.trim() : null)
      : value,
  ]);
  const columns = normalized.map(([key]) => `${key} = ?`).join(', ');
  const values = normalized.map(([, value]) => value);
  const result = stmt(db, `UPDATE ${TABLE} SET ${columns}, vgrp_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ?`).run(...values, id);
  return result.changes > 0 ? true : null;
}, `${TABLE}.updateViewGroup`);

/**
 * Delete every view group for a server/bank scope. Views in those groups are
 * cascade-deleted with their group (views.view_group_id ON DELETE CASCADE),
 * matching the workspace cascade convention.
 */
export const deleteAllViewGroupsByBank = (db, { server_id, bank_id }) => dbExec(() => {
  const sid = requireInt('server_id', server_id);
  const bid = requireString('bank_id', bank_id);
  const result = stmt(db, `DELETE FROM ${TABLE}
    WHERE vgrp_server_id = ? AND vgrp_bank_id = ?`).run(sid, bid);
  return { deleted: result.changes };
}, `${TABLE}.deleteAllViewGroupsByBank`);
