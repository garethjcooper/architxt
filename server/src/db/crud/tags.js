import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import { requireString, dbExec } from '../../utils/db-helpers.js';

const TABLE = 'tags';
const PK = 'tag_id';
const JSON_FIELDS = [];  // No JSON fields in this table

// Use base for generic operations with integer primary key (like contexts)
const base = createBaseCrud(TABLE, PK, JSON_FIELDS, { pkType: 'integer' });

// Export generated base functions
export const getTag = base.get;
export const listTags = base.list;

/**
 * Delete tag — system tags (generated_by = 'system') are read-only and
 * cannot be deleted, matching the metadata system-preset pattern.
 */
export const deleteTag = (db, id) => dbExec(() => {
  const row = stmt(db, `SELECT tag_generated_by FROM ${TABLE} WHERE ${PK} = ?`).get(id);
  if (!row) return false; // Not found — base.del would also return false
  if (row.tag_generated_by === 'system') {
    const err = new Error('System tags cannot be deleted');
    err.code = 'FORBIDDEN';
    throw err;
  }
  const result = stmt(db, `DELETE FROM ${TABLE} WHERE ${PK} = ?`).run(id);
  return result.changes > 0;
}, 'tags.delete');

/**
 * Get usage counts for a list of tag IDs
 * @param {Object} db - Database connection
 * @param {number[]} tagIds - Array of tag IDs
 * @returns {Map<number, number>} Map of tag_id -> count
 */
export const getTagUsageCounts = (db, tagIds) => dbExec(() => {
  const placeholders = tagIds.map(() => '?').join(',');
  const sql = `SELECT tag_id, COUNT(*) as count FROM document_tags WHERE tag_id IN (${placeholders}) GROUP BY tag_id`;
  const rows = stmt(db, sql).all(...tagIds);
  const map = new Map();
  for (const r of rows) map.set(r.tag_id, r.count);
  return map;
}, 'tags.usageCounts');

/**
 * Create tag - expects DB field names from route layer
 * @param {Object} db - Database connection
 * @param {Object} data - Must have tag_name, tag_generated_by
 */
export const createTag = (db, data) => dbExec(() => {
  // Route layer already validated API fields and translated to DB names
  const tagName = data.tag_name;
  const generatedBy = data.tag_generated_by;
  
  // These should already be validated by route layer
  if (!tagName) throw new Error('Internal: tag_name is required');
  if (!generatedBy) throw new Error('Internal: tag_generated_by is required');
  
  const sql = `INSERT INTO ${TABLE} (tag_name, tag_generated_by) VALUES (?, ?)`;
  const result = stmt(db, sql).run(tagName, generatedBy);
  
  return result.lastInsertRowid;
}, 'tags.create');

/**
 * Get a tag by its name.
 * @param {Object} db - Database connection
 * @param {string} tagName - Tag name
 * @returns {Object|null} Tag row, or null if not found
 */
export const getTagByName = (db, tagName) => dbExec(() => {
  const name = requireString('tag_name', tagName);
  const sql = `SELECT * FROM ${TABLE} WHERE tag_name = ?`;
  return stmt(db, sql).get(name) || null;
}, 'tags.getByName');

/**
 * Resolve an existing tag by name, or create it if it does not exist.
 * @param {Object} db - Database connection
 * @param {string} tagName - Tag name
 * @param {string} generatedBy - Value for tag_generated_by when creating
 * @returns {number|null} tag_id, or null if creation failed
 */
export const getOrCreateTagByName = (db, tagName, generatedBy) => dbExec(() => {
  const existing = getTagByName(db, tagName).data;
  if (existing) return existing.tag_id;

  const createdId = createTag(db, {
    tag_name: tagName,
    tag_generated_by: generatedBy,
  });
  return createdId ?? null;
}, 'tags.getOrCreateByName');

/**
 * Update tag - expects DB field names from route layer.
 * System tags (generated_by = 'system') are read-only, matching the
 * metadata system-preset pattern.
 * @param {Object} db - Database connection
 * @param {number} id - Tag ID (INTEGER primary key)
 * @param {Object} data - Fields to update (tag_name plus optional tag_display_name / tag_description)
 * @returns {Promise<{success: true, data: boolean}|{success: false, error: string, code: string}>}
 */
export const updateTag = (db, id, data) => dbExec(() => {
  const tagName = data.tag_name;

  requireString('tag_name', tagName);

  const existing = stmt(db, `SELECT tag_generated_by FROM ${TABLE} WHERE ${PK} = ?`).get(id);
  if (!existing) return null;
  if (existing.tag_generated_by === 'system') {
    const err = new Error('System tags cannot be updated');
    err.code = 'FORBIDDEN';
    throw err;
  }

  const hasDisplay = Object.prototype.hasOwnProperty.call(data, 'tag_display_name');
  const hasDesc = Object.prototype.hasOwnProperty.call(data, 'tag_description');
  const hasSourceType = Object.prototype.hasOwnProperty.call(data, 'tag_source_type');
  let sql = `UPDATE ${TABLE} SET tag_name = ?, tag_updated_at = CURRENT_TIMESTAMP`;
  const params = [tagName];
  if (hasDisplay) { sql += `, tag_display_name = ?`; params.push(data.tag_display_name ?? null); }
  if (hasDesc) { sql += `, tag_description = ?`; params.push(data.tag_description ?? null); }
  if (hasSourceType) { sql += `, tag_source_type = ?`; params.push(data.tag_source_type ?? null); }
  sql += ` WHERE ${PK} = ?`;
  params.push(id);
  const result = stmt(db, sql).run(...params);

  // Return null if no row was updated (not found), true otherwise
  return result.changes > 0 ? true : null;
}, 'tags.update');

/* ---------------------------------------------------------------------------
 * Taxonomy & scope meta layer
 * ------------------------------------------------------------------------- */

export const listTaxonomy = (db) => dbExec(() => {
  const rows = stmt(db, `
    SELECT t.*, p.tag_name AS parent_name
    FROM ${TABLE} t LEFT JOIN ${TABLE} p ON p.${PK} = t.tag_parent_id
    WHERE t.tag_kind = 'taxonomy'
    ORDER BY (t.tag_parent_id IS NULL) DESC, t.tag_parent_id, t.tag_name
  `).all();
  const bases = rows.filter((r) => r.tag_parent_id == null);
  const children = rows.filter((r) => r.tag_parent_id != null);
  return bases.map((b) => ({
    ...b,
    children: children.filter((c) => c.tag_parent_id === b.tag_id),
  }));
}, 'tags.listTaxonomy');

export const listScopes = (db) => dbExec(() => {
  return stmt(db, `SELECT * FROM ${TABLE} WHERE tag_kind = 'scope' ORDER BY tag_name`).all();
}, 'tags.listScopes');

/**
 * Create a user-defined taxonomy child under a base type.
 * Base types must be existing system taxonomy rows with no parent.
 */
export const createTaxonomyChild = (db, parentId, data) => dbExec(() => {
  const parent = stmt(db, `SELECT tag_id, tag_kind, tag_parent_id, tag_generated_by FROM ${TABLE} WHERE ${PK} = ?`).get(parentId);
  if (!parent || parent.tag_kind !== 'taxonomy' || parent.tag_parent_id != null) {
    const err = new Error('Parent must be a taxonomy base type');
    err.code = 'BAD_REQUEST';
    throw err;
  }
  const result = stmt(db, `
    INSERT INTO ${TABLE} (tag_name, tag_generated_by, tag_display_name, tag_description, tag_kind, tag_parent_id, tag_source_type)
    VALUES (?, 'user', ?, ?, 'taxonomy', ?, ?)
  `).run(data.tag_name, data.tag_display_name ?? null, data.tag_description ?? null, parentId, data.tag_source_type ?? null);
  return result.lastInsertRowid;
}, 'tags.createTaxonomyChild');

/**
 * Create a user-defined scope.
 */
export const createScope = (db, data) => dbExec(() => {
  const result = stmt(db, `
    INSERT INTO ${TABLE} (tag_name, tag_generated_by, tag_display_name, tag_description, tag_kind, tag_parent_id)
    VALUES (?, 'user', ?, ?, 'scope', NULL)
  `).run(data.tag_name, data.tag_display_name ?? null, data.tag_description ?? null);
  return result.lastInsertRowid;
}, 'tags.createScope');
