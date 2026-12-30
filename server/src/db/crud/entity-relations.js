import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import { dbExec } from '../../utils/db-helpers.js';
import { withChangeHistory } from './with-change-history.js';

const TABLE = 'entity_relations';
const PK = 'erel_id';

const base = createBaseCrud(TABLE, PK, [], { pkType: 'integer' });

export const getEntityRelation = base.get;
export const listEntityRelations = base.list;
export const deleteEntityRelation = (db, id, ctx) => withChangeHistory(db, { table: TABLE, rowId: id, op: 'delete', write: () => base.del(db, id) }, ctx);

/**
 * List instance relations joined with entity and type names for display.
 * @param {Object} db
 */
export const listAllEntityRelations = (db) => dbExec(() => {
  return stmt(db, `
    SELECT r.*,
      fe.ent_entity_id AS from_entity_id, fe.ent_name AS from_entity_name, ft.et_type_name AS from_type_name,
      te.ent_entity_id AS to_entity_id,   te.ent_name AS to_entity_name,   tt.et_type_name AS to_type_name,
      e.edt_type_name AS edge_type_name
    FROM ${TABLE} r
    JOIN entities fe ON fe.ent_id = r.erel_from_ent_id
    JOIN entity_types ft ON ft.et_id = fe.ent_type_id
    JOIN entities te ON te.ent_id = r.erel_to_ent_id
    JOIN entity_types tt ON tt.et_id = te.ent_type_id
    JOIN edge_types e ON e.edt_id = r.erel_edge_type_id
    ORDER BY r.erel_id DESC
  `).all();
}, 'entity_relations.listAll');

/**
 * List relations where the given entity is the target (incoming).
 * @param {Object} db
 * @param {number} entId
 */
export const listIncomingForEntity = (db, entId) => dbExec(() => {
  return stmt(db, `
    SELECT r.*,
      fe.ent_entity_id AS from_entity_id, fe.ent_name AS from_entity_name, ft.et_type_name AS from_type_name,
      e.edt_type_name AS edge_type_name
    FROM ${TABLE} r
    JOIN entities fe ON fe.ent_id = r.erel_from_ent_id
    JOIN entity_types ft ON ft.et_id = fe.ent_type_id
    JOIN edge_types e ON e.edt_id = r.erel_edge_type_id
    WHERE r.erel_to_ent_id = ?
    ORDER BY r.erel_id DESC
  `).all(entId);
}, 'entity_relations.listIncoming');

/**
 * List relations where the given entity is the source (outgoing).
 * @param {Object} db
 * @param {number} entId
 */
export const listOutgoingForEntity = (db, entId) => dbExec(() => {
  return stmt(db, `
    SELECT r.*,
      te.ent_entity_id AS to_entity_id, te.ent_name AS to_entity_name, tt.et_type_name AS to_type_name,
      e.edt_type_name AS edge_type_name
    FROM ${TABLE} r
    JOIN entities te ON te.ent_id = r.erel_to_ent_id
    JOIN entity_types tt ON tt.et_id = te.ent_type_id
    JOIN edge_types e ON e.edt_id = r.erel_edge_type_id
    WHERE r.erel_from_ent_id = ?
    ORDER BY r.erel_id DESC
  `).all(entId);
}, 'entity_relations.listOutgoing');

/**
 * Required type-level relations targeting the given entity type — used by
 * create/update validation: every required incoming relation needs a parent.
 * @param {Object} db
 * @param {number} toTypeId
 */
export const listRequiredIncomingTypeRelations = (db, toTypeId) => dbExec(() => {
  return stmt(db, `
    SELECT r.*, f.et_type_name AS from_type_name, e.edt_type_name AS edge_type_name
    FROM entity_type_relations r
    JOIN entity_types f ON f.et_id = r.etr_from_type_id
    JOIN edge_types e ON e.edt_id = r.etr_edge_type_id
    WHERE r.etr_to_type_id = ? AND r.etr_required = 1
  `).all(toTypeId);
}, 'entity_relations.listRequiredIncomingTypeRelations');

/**
 * Create an instance relation. Validates that:
 *  - both entities exist and their types match a declared entity_type_relations row
 *    (from entity type, to entity type, edge type).
 * @param {Object} db
 * @param {Object} data — { from_ent_id, to_ent_id, edge_type_id }
 */
export const createEntityRelation = (db, data, ctx) => withChangeHistory(db, { table: TABLE, op: 'insert', write: () => dbExec(() => {
  const { from_ent_id, to_ent_id, edge_type_id } = data;
  if (!from_ent_id || !to_ent_id || !edge_type_id) {
    throw new Error('from_ent_id, to_ent_id and edge_type_id are required');
  }
  const fromEnt = stmt(db, 'SELECT ent_id, ent_type_id FROM entities WHERE ent_id = ?').get(from_ent_id);
  const toEnt = stmt(db, 'SELECT ent_id, ent_type_id FROM entities WHERE ent_id = ?').get(to_ent_id);
  if (!fromEnt || !toEnt) throw new Error('from/to entity not found');
  if (!stmt(db, 'SELECT 1 FROM edge_types WHERE edt_id = ?').get(edge_type_id)) {
    throw new Error('edge_type_id not found');
  }
  const decl = stmt(db, `
    SELECT 1 FROM entity_type_relations
    WHERE etr_from_type_id = ? AND etr_to_type_id = ? AND etr_edge_type_id = ?
  `).get(fromEnt.ent_type_id, toEnt.ent_type_id, edge_type_id);
  if (!decl) {
    throw new Error('No declared entity type relation matches the entity types and edge type of this link');
  }
  const result = stmt(db, `
    INSERT INTO ${TABLE} (erel_from_ent_id, erel_to_ent_id, erel_edge_type_id)
    VALUES (?, ?, ?)
  `).run(from_ent_id, to_ent_id, edge_type_id);
  return result.lastInsertRowid;
}, 'entity_relations.create') }, ctx);

/**
 * Find the parent entity (via a required incoming type relation with the given
 * edge type) for an entity — used for scoped uniqueness and display.
 * @param {Object} db
 * @param {number} entId
 */
export const getParentViaRelation = (db, entId) => dbExec(() => {
  return stmt(db, `
    SELECT r.erel_from_ent_id AS parent_ent_id, r.erel_edge_type_id, e.edt_type_name AS edge_type_name
    FROM ${TABLE} r
    JOIN entities te ON te.ent_id = r.erel_to_ent_id
    JOIN entity_type_relations tr
      ON tr.etr_from_type_id = (SELECT ent_type_id FROM entities WHERE ent_id = r.erel_from_ent_id)
     AND tr.etr_to_type_id = te.ent_type_id
     AND tr.etr_edge_type_id = r.erel_edge_type_id
     AND tr.etr_required = 1
    JOIN edge_types e ON e.edt_id = r.erel_edge_type_id
    WHERE r.erel_to_ent_id = ?
    LIMIT 1
  `).get(entId);
}, 'entity_relations.getParentViaRelation');

/**
 * Transitive ancestor chain of an entity via required relations
 * (child → parent → grandparent …). Used for scope filtering: an entity is
 * "in scope" of S if S appears in its ancestor chain (or is itself).
 * Cycle-safe via a visited set.
 * @param {Object} db
 * @param {number} entId
 * @returns {number[]} ancestor ent_ids, nearest first (excludes entId itself)
 */
export const getAncestorChain = (db, entId) => dbExec(() => {
  const chain = [];
  const visited = new Set([entId]);
  let current = entId;
  for (let depth = 0; depth < 32; depth++) {
    const parent = getParentViaRelation(db, current).data;
    if (!parent || parent.parent_ent_id == null || visited.has(parent.parent_ent_id)) break;
    visited.add(parent.parent_ent_id);
    chain.push(parent.parent_ent_id);
    current = parent.parent_ent_id;
  }
  return chain;
}, 'entity_relations.getAncestorChain');

/**
 * Resolve a scope reference to a db entity id. Accepts a numeric db id or a
 * canonical "type_name:ENTITY-ID" string (e.g. "a-sys:SYS-001").
 * @param {Object} db
 * @param {number|string} scope
 * @returns {number|null}
 */
export const resolveScopeEntityId = (db, scope) => dbExec(() => {
  if (scope === null || scope === undefined || scope === '') return null;
  if (typeof scope === 'number' || /^\d+$/.test(String(scope))) {
    const row = stmt(db, 'SELECT ent_id FROM entities WHERE ent_id = ?').get(Number(scope));
    return row ? row.ent_id : null;
  }
  const str = String(scope);
  const idx = str.indexOf(':');
  if (idx <= 0) return null;
  const typeName = str.slice(0, idx);
  const entityId = str.slice(idx + 1);
  const row = stmt(db, `
    SELECT e.ent_id FROM entities e
    JOIN entity_types t ON t.et_id = e.ent_type_id
    WHERE t.et_type_name = ? AND e.ent_entity_id = ?
  `).get(typeName, entityId);
  return row ? row.ent_id : null;
}, 'entity_relations.resolveScopeEntityId');
