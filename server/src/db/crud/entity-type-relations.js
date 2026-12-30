import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import { dbExec } from '../../utils/db-helpers.js';

const TABLE = 'entity_type_relations';
const PK = 'etr_id';

const base = createBaseCrud(TABLE, PK, [], { pkType: 'integer' });

export const getRelation = base.get;
export const listRelations = base.list;
export const deleteRelation = base.del;

/**
 * List relations where the given type is the target (incoming), joined with
 * the from-type and edge-type names for display/validation.
 * @param {Object} db
 * @param {number} toTypeId
 */
export const listIncomingRelations = (db, toTypeId) => dbExec(() => {
  return stmt(db, `
    SELECT r.*, f.et_type_name AS from_type_name, t.et_type_name AS to_type_name, e.edt_type_name AS edge_type_name
    FROM ${TABLE} r
    JOIN entity_types f ON f.et_id = r.etr_from_type_id
    JOIN entity_types t ON t.et_id = r.etr_to_type_id
    JOIN edge_types  e ON e.edt_id = r.etr_edge_type_id
    WHERE r.etr_to_type_id = ?
  `).all(toTypeId);
}, 'entity_type_relations.listIncoming');

/**
 * List relations where the given type is the source (outgoing).
 * @param {Object} db
 * @param {number} fromTypeId
 */
export const listOutgoingRelations = (db, fromTypeId) => dbExec(() => {
  return stmt(db, `
    SELECT r.*, f.et_type_name AS from_type_name, t.et_type_name AS to_type_name, e.edt_type_name AS edge_type_name
    FROM ${TABLE} r
    JOIN entity_types f ON f.et_id = r.etr_from_type_id
    JOIN entity_types t ON t.et_id = r.etr_to_type_id
    JOIN edge_types  e ON e.edt_id = r.etr_edge_type_id
    WHERE r.etr_from_type_id = ?
  `).all(fromTypeId);
}, 'entity_type_relations.listOutgoing');

/**
 * List all relations with joined names.
 * @param {Object} db
 */
export const listAllRelations = (db) => dbExec(() => {
  return stmt(db, `
    SELECT r.*, f.et_type_name AS from_type_name, t.et_type_name AS to_type_name, e.edt_type_name AS edge_type_name
    FROM ${TABLE} r
    JOIN entity_types f ON f.et_id = r.etr_from_type_id
    JOIN entity_types t ON t.et_id = r.etr_to_type_id
    JOIN edge_types  e ON e.edt_id = r.etr_edge_type_id
    ORDER BY f.et_type_name, t.et_type_name, e.edt_type_name
  `).all();
}, 'entity_type_relations.listAll');

/**
 * Create a relation row. Validates that from/to types and edge type exist.
 * @param {Object} db
 * @param {Object} data — { from_type_id, to_type_id, edge_type_id, cardinality?, required? }
 */
export const createRelation = (db, data) => dbExec(() => {
  const { from_type_id, to_type_id, edge_type_id, cardinality = 'many', required = 0 } = data;
  if (!from_type_id || !to_type_id || !edge_type_id) {
    throw new Error('from_type_id, to_type_id and edge_type_id are required');
  }
  for (const [table, col, id] of [['entity_types', 'et_id', from_type_id], ['entity_types', 'et_id', to_type_id], ['edge_types', 'edt_id', edge_type_id]]) {
    if (!stmt(db, `SELECT 1 FROM ${table} WHERE ${col} = ?`).get(id)) {
      throw new Error(`Referenced ${table} row ${id} not found`);
    }
  }
  const result = stmt(db, `
    INSERT INTO ${TABLE} (etr_from_type_id, etr_to_type_id, etr_edge_type_id, etr_cardinality, etr_required)
    VALUES (?, ?, ?, ?, ?)
  `).run(from_type_id, to_type_id, edge_type_id, String(cardinality || 'many'), required ? 1 : 0);
  return result.lastInsertRowid;
}, 'entity_type_relations.create');

/**
 * Update a relation row (cardinality / required only; from/to/edge are its identity).
 * @param {Object} db
 * @param {number} id
 * @param {Object} data
 */
export const updateRelation = (db, id, data) => dbExec(() => {
  const { cardinality, required } = data;
  const updates = [];
  const params = [];
  if (cardinality !== undefined) { updates.push('etr_cardinality = ?'); params.push(String(cardinality)); }
  if (required !== undefined) { updates.push('etr_required = ?'); params.push(required ? 1 : 0); }
  if (updates.length === 0) return true;
  params.push(id);
  stmt(db, `UPDATE ${TABLE} SET ${updates.join(', ')} WHERE ${PK} = ?`).run(...params);
  return true;
}, 'entity_type_relations.update');
