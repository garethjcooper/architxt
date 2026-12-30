import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import { requireInt, dbExec } from '../../utils/db-helpers.js';
import { countDocumentsForTerms, findDocumentsByTerms } from '../../services/search/full-text.js';
import { createEntityRelation, listRequiredIncomingTypeRelations, getParentViaRelation } from './entity-relations.js';
import { withChangeHistory } from './with-change-history.js';
import { markGraphNodesStaleForEntity } from '../../services/contextual-graph/entity-node-staleness.js';

const TABLE = 'entities';
const PK = 'ent_id';
const JSON_FIELDS = ['ent_aliases'];

const base = createBaseCrud(TABLE, PK, JSON_FIELDS, { pkType: 'integer' });

export const getEntity = base.get;
export const deleteEntity = (db, id, ctx) => withChangeHistory(db, {
  table: TABLE,
  rowId: id,
  op: 'delete',
  write: () => {
    // Capture the catalog identity before deletion so the working-graph node
    // can be marked stale (Views palette + view sync exclude stale nodes).
    const existing = stmt(db, `
      SELECT e.ent_entity_id, t.et_type_name
      FROM ${TABLE} e JOIN entity_types t ON e.ent_type_id = t.et_id
      WHERE e.${PK} = ?
    `).get(id);
    const result = base.del(db, id);
    if (existing) markGraphNodesStaleForEntity(db, existing);
    return result;
  },
}, ctx);

/**
 * Fetch all entities joined with their type names for Hindsight sync.
 * Returns rows ordered by type name then entity id.
 * @param {Object} db
 * @returns {Promise<{success: true, data: Array}>}
 */
export const getEntitiesForSync = (db) => dbExec(() => {
  const sql = `
    SELECT e.ent_entity_id, e.ent_name, et.et_type_name, et.et_description
    FROM entities e
    JOIN entity_types et ON e.ent_type_id = et.et_id
    ORDER BY et.et_type_name, e.ent_entity_id
  `;
  return stmt(db, sql).all();
}, 'entities.getForSync');

/**
 * Fetch all entities joined with their type names.
 * @param {Object} db
 * @returns {Promise<{success: true, data: Array}>}
 */
export const getAllEntitiesWithTypes = (db) => dbExec(() => {
  const sql = `
    SELECT e.ent_id, e.ent_entity_id, e.ent_name, e.ent_description, e.ent_aliases, et.et_type_name, et.et_description
    FROM entities e
    JOIN entity_types et ON e.ent_type_id = et.et_id
    ORDER BY e.ent_entity_id
  `;
  return stmt(db, sql).all();
}, 'entities.getAllWithTypes');

/**
 * Get usage counts for a list of entity IDs (counts documents with entity in content)
 * @param {Object} db - Database connection
 * @param {string[]} entIds - Array of entity IDs
 * @returns {Map<string, number>} Map of ent_entity_id -> count
 */
export const getEntityUsageCounts = (db, entIds) => dbExec(() => {
  if (!entIds || entIds.length === 0) return new Map();

  const placeholders = entIds.map(() => '?').join(',');
  const sql = `
    SELECT e.ent_entity_id, e.ent_name, e.ent_aliases
    FROM entities e
    WHERE e.ent_entity_id IN (${placeholders})
  `;
  const rows = stmt(db, sql).all(...entIds);

  const termGroups = [];
  for (const r of rows) {
    if (r.ent_entity_id) termGroups.push({ entityId: r.ent_entity_id, term: r.ent_entity_id });
    if (r.ent_name) termGroups.push({ entityId: r.ent_entity_id, term: r.ent_name });
    const aliases = JSON.parse(r.ent_aliases || '[]');
    for (const alias of aliases) {
      if (alias) termGroups.push({ entityId: r.ent_entity_id, term: alias });
    }
  }

  const result = countDocumentsForTerms(db, termGroups);
  return result.success ? result.data : new Map();
}, 'entities.usageCounts');

/**
 * Validate that name, id, and aliases don't conflict with existing rows.
 * For entities with a parent link (required incoming type relation), alias
 * collisions are only rejected within the SAME parent scope — the same alias
 * under a different parent is allowed (e.g. one route exposed by two systems).
 */
function checkUniqueConflicts(db, typeId, entityId, name, aliases, excludeId = null, parentEntId = null) {
  // Check ent_entity_id uniqueness
  const idSql = excludeId
    ? `SELECT ent_entity_id AS val FROM ${TABLE} WHERE ent_entity_id = ? AND ${PK} != ?`
    : `SELECT ent_entity_id AS val FROM ${TABLE} WHERE ent_entity_id = ?`;
  const idParams = excludeId ? [entityId, excludeId] : [entityId];
  const idDup = stmt(db, idSql).get(...idParams);
  if (idDup) {
    return { ok: false, field: 'entity_id', conflict: idDup.val };
  }

  // Check ent_name uniqueness — scoped to the same parent for parent-scoped
// entities (a type with a required incoming relation): the same name under a
// different parent is allowed (e.g. /api/v1/health exposed by two systems).
// Global for unscoped entities.
  const nameSql = excludeId
    ? `SELECT ent_name AS val FROM ${TABLE} WHERE ent_name = ? AND ${PK} != ?`
    : `SELECT ent_name AS val FROM ${TABLE} WHERE ent_name = ?`;
  const nameParams = excludeId ? [name, excludeId] : [name];
  let nameDup = stmt(db, nameSql).get(...nameParams);
  if (nameDup && parentEntId) {
    const scoped = stmt(db, `
      SELECT ent_name AS val FROM ${TABLE} c
      WHERE c.ent_name = ? AND ${PK} != ?
        AND EXISTS(SELECT 1 FROM entity_relations r WHERE r.erel_to_ent_id = c.ent_id AND r.erel_from_ent_id = ?)
      LIMIT 1
    `).get(name, excludeId ?? -1, parentEntId);
    if (!scoped) nameDup = null;
  }
  if (nameDup) {
    return { ok: false, field: 'name', conflict: nameDup.val };
  }

  // Check that none of {entity_id, name, aliases} collide with existing rows.
  // Each candidate text is checked individually so the error names the exact value.
  // For parent-scoped entities (parentEntId set), name and alias collisions are
  // only conflicts within the SAME parent scope; entity_id always conflicts
  // globally. Unscoped entities keep fully global name/alias uniqueness.
  const allTexts = [entityId, name, ...(aliases || [])].filter(Boolean);
  for (const text of allTexts) {
    const isAlias = text !== entityId && text !== name;
    const isGlobal = text === entityId || !parentEntId;
    const dupSql = excludeId
      ? `SELECT ? AS val FROM ${TABLE} c WHERE ${PK} != ? AND (
          c.ent_entity_id = ? OR c.ent_name = ? OR EXISTS(
            SELECT 1 FROM json_each(c.ent_aliases) WHERE value = ?
          )
        ) AND (? = 1 OR EXISTS(
            SELECT 1 FROM entity_relations r2
            WHERE r2.erel_to_ent_id = c.ent_id AND r2.erel_from_ent_id = ?
          ))
        LIMIT 1`
      : `SELECT ? AS val FROM ${TABLE} c WHERE (
          c.ent_entity_id = ? OR c.ent_name = ? OR EXISTS(
            SELECT 1 FROM json_each(c.ent_aliases) WHERE value = ?
          )
        ) AND (? = 1 OR EXISTS(
            SELECT 1 FROM entity_relations r2
            WHERE r2.erel_to_ent_id = c.ent_id AND r2.erel_from_ent_id = ?
          ))
        LIMIT 1`;
    const dupParams = excludeId
      ? [text, excludeId, text, text, text, isGlobal ? 1 : 0, parentEntId]
      : [text, text, text, text, isGlobal ? 1 : 0, parentEntId];
    const dup = stmt(db, dupSql).get(...dupParams);
    if (dup) {
      return { ok: false, field: 'alias', conflict: dup.val };
    }
  }

  return { ok: true };
}

/**
 * Create entity with JSON aliases
 * @param {Object} db
 * @param {Object} data — { type_id, entity_id, name, description, aliases, generated_by }
 */
export const createEntity = (db, data, ctx) => withChangeHistory(db, { table: TABLE, op: 'insert', write: () => dbExec(() => {
  const { type_id, entity_id, name, description, aliases = [], case_match, word_boundary_match, generated_by, related_entity_id, related_edge_type_id } = data;

  if (!entity_id) throw new Error('Internal: entity_id is required');
  if (!name) throw new Error('Internal: name is required');
  if (!type_id) throw new Error('Internal: type_id is required');

  const typeRow = stmt(db, 'SELECT et_type_name FROM entity_types WHERE et_id = ?').get(type_id);
  if (!typeRow) throw new Error('Entity type not found');

  // Required incoming type relations must be satisfied by a parent entity of
  // the declared from-type, linked through an instance relation of the declared
  // edge type.
  const requiredRels = listRequiredIncomingTypeRelations(db, type_id).data ?? [];
  let parentEntId = null;
  if (requiredRels.length > 0) {
    if (!related_entity_id) {
      throw new Error(`Entity type "${typeRow.et_type_name}" requires a related (parent) entity (related_entity_id)`);
    }
    const relRow = stmt(db, 'SELECT ent_id, ent_type_id FROM entities WHERE ent_id = ?').get(related_entity_id);
    if (!relRow) throw new Error('Related entity not found');
    const rel = requiredRels.find((r) => r.etr_from_type_id === relRow.ent_type_id && (related_edge_type_id ? r.etr_edge_type_id === related_edge_type_id : true));
    if (!rel) {
      throw new Error(`Related entity must be of type "${requiredRels.map((r) => r.from_type_name).join('" or "')}" (via ${requiredRels.map((r) => `[${r.edge_type_name}]`).join(' or ')})`);
    }
    parentEntId = related_entity_id;
  }

  const finalName = name;
  const finalAliases = [...aliases];

  const conflict = checkUniqueConflicts(db, type_id, entity_id, finalName, finalAliases, null, parentEntId);
  if (!conflict.ok) {
    throw new Error(`Duplicate ${conflict.field}: "${conflict.conflict}" already exists`);
  }

  const sql = `INSERT INTO ${TABLE} (ent_type_id, ent_entity_id, ent_name, ent_description, ent_aliases, ent_case_match, ent_word_boundary_match, ent_generated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
  const result = stmt(db, sql).run(
    type_id, entity_id, finalName, description || null,
    JSON.stringify(finalAliases), case_match ?? null, word_boundary_match ?? null, generated_by || null
  );
  const newId = result.lastInsertRowid;

  // Create the instance-level parent link (validated against the type-level declaration).
  if (parentEntId) {
    const rel = requiredRels.find((r) => r.etr_from_type_id === stmt(db, 'SELECT ent_type_id FROM entities WHERE ent_id = ?').get(parentEntId).ent_type_id);
    createEntityRelation(db, {
      from_ent_id: parentEntId,
      to_ent_id: newId,
      edge_type_id: rel.etr_edge_type_id,
    });
  }
  return newId;
}, 'entities.create') }, ctx);

/**
 * Get entity with its type info
 * @param {Object} db
 * @param {number} id
 */
export const getEntityWithType = (db, id) => dbExec(() => {
  const sql = `
    SELECT e.*, t.et_type_name, t.et_id_label, t.et_name_label, t.et_case_match, t.et_word_boundary_match,
           t.et_uses_entity_id_pattern, t.et_id_format_prefix, t.et_min_id_digits, t.et_id_separator
    FROM ${TABLE} e
    JOIN entity_types t ON e.ent_type_id = t.et_id
    WHERE e.${PK} = ?
  `;
  const row = stmt(db, sql).get(requireInt(PK, id));
  if (!row) return null;

  return {
    ...row,
    ent_aliases: JSON.parse(row.ent_aliases || '[]'),
  };
}, 'entities.getWithType');

/**
 * List all entities with type name
 * @param {Object} db
 */
export const listEntitiesWithType = (db) => dbExec(() => {
  const rows = stmt(db, `
    SELECT e.*, t.et_type_name, t.et_id_label, t.et_name_label, t.et_case_match, t.et_word_boundary_match,
           t.et_uses_entity_id_pattern, t.et_id_format_prefix, t.et_min_id_digits, t.et_id_separator,
           (SELECT pe.ent_entity_id FROM entity_relations r
             JOIN entities pe ON pe.ent_id = r.erel_from_ent_id
             JOIN entity_type_relations tr
               ON tr.etr_from_type_id = pe.ent_type_id
              AND tr.etr_to_type_id = e.ent_type_id
              AND tr.etr_edge_type_id = r.erel_edge_type_id
              AND tr.etr_required = 1
             WHERE r.erel_to_ent_id = e.ent_id LIMIT 1) AS parent_entity_id,
           (SELECT pe.ent_entity_id FROM entity_relations r
             JOIN entities pe ON pe.ent_id = r.erel_from_ent_id
             JOIN entity_type_relations tr
               ON tr.etr_from_type_id = pe.ent_type_id
              AND tr.etr_to_type_id = e.ent_type_id
              AND tr.etr_edge_type_id = r.erel_edge_type_id
              AND tr.etr_required = 1
             WHERE r.erel_to_ent_id = e.ent_id LIMIT 1) AS related_entity_ref,
           (SELECT pe.ent_name FROM entity_relations r
             JOIN entities pe ON pe.ent_id = r.erel_from_ent_id
             JOIN entity_type_relations tr
               ON tr.etr_from_type_id = pe.ent_type_id
              AND tr.etr_to_type_id = e.ent_type_id
              AND tr.etr_edge_type_id = r.erel_edge_type_id
              AND tr.etr_required = 1
             WHERE r.erel_to_ent_id = e.ent_id LIMIT 1) AS parent_name
    FROM ${TABLE} e
    JOIN entity_types t ON e.ent_type_id = t.et_id
    ORDER BY e.${PK} DESC
  `).all();

  return rows.map(r => ({
    ...r,
    ent_aliases: JSON.parse(r.ent_aliases || '[]'),
  }));
}, 'entities.listWithType');

/**
 * List entities scoped by type for detection matching
 * Returns flat { id, entity_id, name, aliases[], type_name }
 */
export const listEntitiesForDetection = (db) => dbExec(() => {
  const rows = stmt(db, `
    SELECT e.*, t.et_type_name, t.et_case_match AS type_case_match, t.et_word_boundary_match AS type_word_boundary_match
    FROM ${TABLE} e
    JOIN entity_types t ON e.ent_type_id = t.et_id
  `).all();
  return rows.map(r => ({
    id: r.ent_id,
    entity_id: r.ent_entity_id,
    name: r.ent_name,
    aliases: JSON.parse(r.ent_aliases || '[]'),
    type_id: r.ent_type_id,
    type_name: r.et_type_name,
    type_case_match: r.type_case_match,
    type_word_boundary_match: r.type_word_boundary_match,
    case_match: r.ent_case_match,
    word_boundary_match: r.ent_word_boundary_match,
    description: r.ent_description,
  }));
}, 'entities.listForDetection');

/**
 * Update entity
 * @param {Object} db
 * @param {number} id
 * @param {Object} data
 */
export const updateEntity = (db, id, data, ctx) => withChangeHistory(db, { table: TABLE, rowId: id, op: 'update', write: () => dbExec(() => {
  const { type_id, entity_id, name, description, aliases, case_match, word_boundary_match, generated_by, related_entity_id, related_edge_type_id } = data;

  const existing = stmt(db, `SELECT ent_type_id, ent_entity_id, ent_name, ent_aliases FROM ${TABLE} WHERE ${PK} = ?`).get(id);
  if (!existing) {
    throw new Error('Entity not found');
  }

  // Immutability guards: ent_entity_id is create-only; type changes are rejected
  // when the entity participates in an instance relation (as parent or child).
  if (entity_id !== undefined && entity_id !== existing.ent_entity_id) {
    throw new Error('entity_id is immutable after creation');
  }
  if (type_id !== undefined && type_id !== existing.ent_type_id) {
    const refs = stmt(db, `
      SELECT COUNT(*) AS n FROM entity_relations
      WHERE erel_from_ent_id = ? OR erel_to_ent_id = ?
    `).get(id, id).n;
    if (refs > 0) {
      throw new Error('Cannot change type of an entity linked by an entity relation');
    }
  }

  // Validate uniqueness if any of the identifier fields changed
  const newId = entity_id !== undefined ? entity_id : existing.ent_entity_id;
  const newName = name !== undefined ? name : existing.ent_name;
  const newAliases = aliases !== undefined ? aliases : JSON.parse(existing.ent_aliases || '[]');
  const parent = getParentViaRelation(db, id).data;
  const newParentEntId = related_entity_id !== undefined ? related_entity_id : (parent?.parent_ent_id ?? null);

  if (entity_id !== undefined || name !== undefined || aliases !== undefined) {
    const conflict = checkUniqueConflicts(db, existing.ent_type_id, newId, newName, newAliases, id, newParentEntId);
    if (!conflict.ok) {
      throw new Error(`Duplicate ${conflict.field}: "${conflict.conflict}" already exists`);
    }
  }

  // Re-point the parent link when related_entity_id changes: delete existing
  // required incoming instance relations and create the new one.
  if (related_entity_id !== undefined) {
    const requiredRels = listRequiredIncomingTypeRelations(db, existing.ent_type_id).data ?? [];
    stmt(db, `DELETE FROM entity_relations WHERE erel_to_ent_id = ?`).run(id);
    if (related_entity_id) {
      const relRow = stmt(db, 'SELECT ent_id, ent_type_id FROM entities WHERE ent_id = ?').get(related_entity_id);
      if (!relRow) throw new Error('Related entity not found');
      const rel = requiredRels.find((r) => r.etr_from_type_id === relRow.ent_type_id && (related_edge_type_id ? r.etr_edge_type_id === related_edge_type_id : true));
      if (!rel) throw new Error('Related entity type does not satisfy a required relation of this entity type');
      createEntityRelation(db, { from_ent_id: related_entity_id, to_ent_id: id, edge_type_id: rel.etr_edge_type_id });
    }
  }

  const updates = ['ent_updated_at = CURRENT_TIMESTAMP'];
  const params = [];

  if (type_id !== undefined) { updates.push('ent_type_id = ?'); params.push(type_id); }
  if (entity_id !== undefined) { updates.push('ent_entity_id = ?'); params.push(entity_id); }
  if (name !== undefined) { updates.push('ent_name = ?'); params.push(name); }
  if (description !== undefined) { updates.push('ent_description = ?'); params.push(description); }
  if (aliases !== undefined) { updates.push('ent_aliases = ?'); params.push(JSON.stringify(aliases)); }
  if (case_match !== undefined) { updates.push('ent_case_match = ?'); params.push(case_match); }
  if (word_boundary_match !== undefined) { updates.push('ent_word_boundary_match = ?'); params.push(word_boundary_match); }
  if (generated_by !== undefined) { updates.push('ent_generated_by = ?'); params.push(generated_by); }

  if (updates.length > 1) {
    params.push(id);
    stmt(db, `UPDATE ${TABLE} SET ${updates.join(', ')} WHERE ${PK} = ?`).run(...params);
  }

  return true;
}, 'entities.update') }, ctx);

/**
 * Find documents whose indexed content contains any of the selected entities.
 * Delegates term matching to the full-text search adapter so the entities CRUD
 * module stays independent of the underlying search engine.
 */
export const findDocumentsForEntities = (db, entIds, options = {}) => dbExec(() => {
  if (!entIds || entIds.length === 0) return [];

  const placeholders = entIds.map(() => '?').join(',');
  const entityRows = stmt(db, `
    SELECT e.ent_entity_id, e.ent_name, e.ent_aliases
    FROM entities e
    WHERE e.ent_id IN (${placeholders})
  `).all(...entIds);

  if (entityRows.length === 0) return [];

  const terms = new Set();
  for (const row of entityRows) {
    if (row.ent_entity_id) terms.add(row.ent_entity_id);
    if (row.ent_name) terms.add(row.ent_name);
    const aliases = JSON.parse(row.ent_aliases || '[]');
    for (const alias of aliases) {
      if (alias) terms.add(alias);
    }
  }

  const result = findDocumentsByTerms(db, Array.from(terms), { limit: options.limit });
  return result.success ? result.data : [];
}, 'entities.findDocuments');

/**
 * Compute the next entity id for a given entity type.
 */
export const getNextEntityIdForType = (db, type, options = {}) => dbExec(() => {
  if (!type?.et_uses_entity_id_pattern) return null;

  const { excludeEntityId } = options;
  const prefix = (type.et_id_format_prefix || '').trim();
  const separator = type.et_id_separator === '-' ? '-' : '';
  const digits = Math.max(1, Math.min(10, type.et_min_id_digits ?? 3));
  const typeId = requireInt('type_id', type.et_id);

  // Select all entity ids for this type so we can find the max numeric suffix.
  const rows = stmt(db, `SELECT ent_entity_id FROM ${TABLE} WHERE ent_type_id = ?`).all(typeId);
  const existingIds = new Set(rows.map((r) => r.ent_entity_id));

  // Build a regex matching the type pattern so we only consider conforming ids.
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedSep = separator.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escapedPrefix}${escapedSep}\\d{${digits},}$`);

  let max = 0;
  for (const { ent_entity_id: id } of rows) {
    if (excludeEntityId && id === excludeEntityId) continue;
    if (!pattern.test(id)) continue;
    const match = id.match(/(\d+)$/);
    if (!match) continue;
    const n = Number(match[1]);
    if (Number.isFinite(n) && n >= 0 && n > max) {
      max = n;
    }
  }

  let next = max + 1;
  let candidate = `${prefix}${separator}${String(next).padStart(digits, '0')}`;
  while (existingIds.has(candidate) && next < Number.MAX_SAFE_INTEGER) {
    if (candidate === excludeEntityId) {
      next += 1;
      candidate = `${prefix}${separator}${String(next).padStart(digits, '0')}`;
      continue;
    }
    next += 1;
    candidate = `${prefix}${separator}${String(next).padStart(digits, '0')}`;
  }

  return candidate;
}, 'entities.getNextEntityIdForType');

export const batchUpdateEntityConfig = (db, entIds, config) => dbExec(() => {
  const ids = entIds.map((id) => requireInt('ent_id', id));

  const updates = [];
  const values = [];

  if (config.type_id !== undefined && config.type_id !== null) {
    updates.push('ent_type_id = ?');
    values.push(requireInt('type_id', config.type_id));
  }
  if (config.case_match !== undefined && config.case_match !== null) {
    updates.push('ent_case_match = ?');
    values.push(config.case_match);
  }
  if (config.word_boundary_match !== undefined && config.word_boundary_match !== null) {
    updates.push('ent_word_boundary_match = ?');
    values.push(config.word_boundary_match);
  }

  if (updates.length === 0 || ids.length === 0) {
    return { entitiesUpdated: 0 };
  }

  const placeholders = ids.map(() => '?').join(',');
  const sql = `UPDATE ${TABLE} SET ${updates.join(', ')}, ent_updated_at = CURRENT_TIMESTAMP WHERE ${PK} IN (${placeholders})`;
  const result = stmt(db, sql).run(...values, ...ids);

  return { entitiesUpdated: result.changes };
}, 'entities.batchUpdateConfig');
