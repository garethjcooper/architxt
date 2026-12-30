import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import { fromJson, toJson, requireInt, requireField, requireNonEmpty, dbExec } from '../../utils/db-helpers.js';
import { getSqlPresenceExpression } from '../../entity-tag-format.js';
import { upsertFtsDocument, deleteFtsDocument } from '../../services/search/full-text.js';
import { withChangeHistory, getActorContext } from './with-change-history.js';
import { recordChange } from './change-log.js';

const TABLE = 'documents';
const PK = 'doc_id';
const JSON_FIELDS = ['doc_processing_history', 'doc_processing_progress', 'doc_tags', 'doc_metadata', 'doc_context', 'doc_system_context', 'doc_content_blocks', 'doc_processing_options'];

/**
 * Present a document's { id, description } context object as stored: the raw
 * user-set context row. The system document-type half is exposed separately
 * via doc_system_context — and consumers that need the compiled system+user
 * text (Hindsight push, compare) build it themselves with
 * applySystemTraceContext.
 */
function applyDocumentContext(docContext, _docSourceType) {
  return docContext;
}

const base = createBaseCrud(TABLE, PK, JSON_FIELDS);

// Use base for generic delete
export const deleteDocument = (db, id, ctx) => withChangeHistory(db, {
  table: TABLE,
  rowId: id,
  op: 'delete',
  write: () => dbExec(() => {
    const result = base.del(db, id);
    deleteFtsDocument(db, id);
    return result;
  }, 'documents.delete'),
}, ctx);

// Tag/metadata subqueries for list/get
const DOC_TAGS_SQL = `
  (SELECT json_group_array(json_object('id', t.tag_id, 'name', t.tag_name, 'kind', t.tag_kind, 'display_name', t.tag_display_name, 'parent_id', t.tag_parent_id, 'parent_name', p.tag_name, 'source_type', t.tag_source_type))
   FROM document_tags dt
   JOIN tags t ON dt.tag_id = t.tag_id
   LEFT JOIN tags p ON p.tag_id = t.tag_parent_id
   WHERE dt.doc_id = d.doc_id)`;

/**
 * Derive a document's effective source type from its taxonomy child tag
 * (tags.tag_source_type), falling back to the legacy documents.doc_source_type
 * column. Returns 'document' when neither is set.
 */
export function effectiveDocSourceType(db, docId, fallbackSourceType) {
  const fallback = fallbackSourceType || 'document';
  try {
    const row = stmt(db, `
      SELECT t.tag_source_type
      FROM document_tags dt
      JOIN tags t ON dt.tag_id = t.tag_id
      WHERE dt.doc_id = ? AND t.tag_kind = 'taxonomy' AND t.tag_parent_id IS NOT NULL
        AND t.tag_source_type IN ('document', 'trace', 'repository')
      ORDER BY t.tag_source_type = 'trace' DESC, t.tag_source_type = 'repository' DESC
      LIMIT 1
    `).get(requireInt('doc_id', docId));
    return row?.tag_source_type || fallback;
  } catch {
    return fallback;
  }
}

const DOC_METADATA_SQL = `
  (SELECT json_group_array(json_object('id', m.meta_id, 'key', m.meta_key, 'value', m.meta_value))
   FROM document_metadata dm
   JOIN metadata m ON dm.meta_id = m.meta_id
   WHERE dm.doc_id = d.doc_id)`;

const DOC_CONTEXT_SQL = `
  (SELECT json_object('id', c.ctxt_id, 'description', c.ctxt_desc)
   FROM contexts c
   WHERE c.ctxt_id = d.ctxt_id)`;

// Raw system context row (trace/repository docs) — never prepended/modified here
const DOC_SYSTEM_CONTEXT_SQL = `
  (SELECT json_object('id', c.ctxt_id, 'description', c.ctxt_desc, 'generated_by', c.ctxt_generated_by)
   FROM contexts c
   WHERE c.ctxt_id = d.doc_system_ctxt_id)`;

// Override get - include tags/metadata/content
export const getDocument = (db, id) => dbExec(() => {
  const sql = `
    SELECT d.*,
      ${DOC_TAGS_SQL} AS doc_tags,
      ${DOC_METADATA_SQL} AS doc_metadata,
      ${DOC_CONTEXT_SQL} AS doc_context,
      ${DOC_SYSTEM_CONTEXT_SQL} AS doc_system_context
    FROM documents d
    WHERE d.doc_id = ?
  `;
  const row = stmt(db, sql).get(requireInt('doc_id', id));
  const parsed = fromJson(row, JSON_FIELDS);
  if (parsed) {
    parsed.doc_context = applyDocumentContext(parsed.doc_context, parsed.doc_source_type);
  }
  return parsed;
}, 'documents.get');

// Fetch all documents with fields needed for diff comparison
export const getDocumentsForDiff = (db) => dbExec(() => {
  const sql = `
    SELECT d.doc_id, d.doc_ext_id, d.doc_content_hash, d.doc_filename, d.doc_status,
           d.doc_timestamp, d.ctxt_id, d.doc_full_path, d.doc_authors, d.doc_content,
           CASE WHEN ${getSqlPresenceExpression('d.doc_content')} THEN 1 ELSE 0 END AS doc_has_entities
    FROM documents d
    WHERE d.doc_ext_id IS NOT NULL
    ORDER BY d.doc_ext_id
  `;
  return stmt(db, sql).all();
}, 'documents.getForDiff');

// Fetch all document-context associations for diff comparison
export const getAllDocumentContexts = (db) => dbExec(() => {
  const sql = `
    SELECT d.doc_id, d.doc_source_type, c.ctxt_desc
    FROM documents d
    JOIN contexts c ON d.ctxt_id = c.ctxt_id
    WHERE d.ctxt_id IS NOT NULL
  `;
  return stmt(db, sql).all();
}, 'documents.getAllContexts');

// Fetch document by external ID
export const getDocumentByExtId = (db, extId) => dbExec(() => {
  const sql = `
    SELECT doc_id, doc_ext_id, doc_content_hash, doc_filename, doc_timestamp, ctxt_id, doc_source_type
    FROM documents WHERE doc_ext_id = ?
  `;
  return stmt(db, sql).get(extId);
}, 'documents.getByExtId');

// Override list - exclude doc_content and doc_content_blocks
export const listDocuments = (db, options = {}) => dbExec(() => {
  const { status, limit = 100, offset = 0 } = options;

  let conditions = [];
  let params = [];

  if (status !== undefined) {
    conditions.push('doc_status = ?');
    params.push(status);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `
    SELECT d.doc_id, d.doc_ext_id, d.doc_status, d.doc_content_hash,
      d.doc_source_path, d.doc_source_type, d.doc_filename, d.doc_authors, d.doc_generated_by, d.ctxt_id,
      d.doc_system_ctxt_id,
      d.doc_full_path,
      d.doc_processing_progress, d.doc_processing_history,
      d.doc_processing_options,
      d.doc_timestamp, d.doc_created_at, d.doc_updated_at,
      ROUND(LENGTH(d.doc_content) / 1000.0, 1) AS doc_content_length_k,
      CASE WHEN ${getSqlPresenceExpression('d.doc_content')} THEN 1 ELSE 0 END AS doc_has_entities,
      ${DOC_TAGS_SQL} AS doc_tags,
      ${DOC_METADATA_SQL} AS doc_metadata,
      ${DOC_CONTEXT_SQL} AS doc_context,
      ${DOC_SYSTEM_CONTEXT_SQL} AS doc_system_context
    FROM documents d
    ${whereClause}
    ORDER BY doc_created_at DESC
    LIMIT ? OFFSET ?
  `;
  const rows = stmt(db, sql).all(...params, requireInt('limit', limit), requireInt('offset', offset));
  return rows.map(r => {
    const parsed = fromJson(r, JSON_FIELDS);
    if (parsed) {
      parsed.doc_context = applyDocumentContext(parsed.doc_context, parsed.doc_source_type);
    }
    return parsed;
  });
}, 'documents.list');

// Explicit - needs JSON handling
export const createDocument = (db, data, ctx) => withChangeHistory(db, { table: TABLE, op: 'insert', write: () => dbExec(() => {
  requireField(data, 'doc_source_path');

  const jsonData = toJson(data, JSON_FIELDS);
  const cols = Object.keys(jsonData);
  const placeholders = cols.map(() => '?').join(',');

  const sql = `INSERT INTO ${TABLE} (${cols.join(',')}) VALUES (${placeholders})`;
  const values = cols.map(c => jsonData[c]);

  const result = stmt(db, sql).run(...values);

  // Keep FTS index in sync for newly inserted content
  const docId = result.lastInsertRowid;
  upsertFtsDocument(db, docId, jsonData.doc_content);

  return docId;
}, 'documents.create') }, ctx);

// Explicit - needs partial update logic
export const updateDocument = (db, id, data, ctx) => withChangeHistory(db, { table: TABLE, rowId: id, op: 'update', write: () => dbExec(() => {
  const cols = requireNonEmpty(data, 'fields');
  const jsonData = toJson(data, JSON_FIELDS);

  const setClause = cols.map(c => `${c} = ?`).join(',');
  const sql = `UPDATE ${TABLE} SET ${setClause}, doc_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ?`;
  const values = [...cols.map(c => jsonData[c]), requireInt('doc_id', id)];

  const result = stmt(db, sql).run(...values);

  // Keep FTS index in sync if doc_content changed
  if (cols.includes('doc_content')) {
    upsertFtsDocument(db, id, jsonData.doc_content);
  }

  return result.changes > 0;
}, 'documents.update') }, ctx);

// Custom - find next document ready for extraction (no state change)
export const getNextReadyToExtractDocument = (db) => dbExec(() => {
  const sql = `SELECT ${PK} FROM ${TABLE} WHERE doc_status = 'ready_to_extract' ORDER BY doc_created_at ASC LIMIT 1`;
  const row = stmt(db, sql).get();
  return row ? row.doc_id : null;
}, 'documents.getNextReady');

// Custom - find oldest document stuck in request_release (no state change)
export const getNextStalledReleaseDocument = (db) => dbExec(() => {
  const sql = `SELECT ${PK} FROM ${TABLE} WHERE doc_status = 'request_release' ORDER BY doc_created_at ASC LIMIT 1`;
  const row = stmt(db, sql).get();
  return row ? row.doc_id : null;
}, 'documents.getNextStalledRelease');

// Custom - atomic claim: update status only if currently ready_to_extract
export const claimDocument = (db, id) => dbExec(() => {
  const sql = `UPDATE ${TABLE} SET doc_status = 'processing_extract', doc_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ? AND doc_status = 'ready_to_extract'`;
  const result = stmt(db, sql).run(requireInt('doc_id', id));
  return result.changes > 0;
}, 'documents.claim');

// Custom - atomic claim for release: update status only if currently request_release
export const claimReleaseDocument = (db, id) => dbExec(() => {
  const sql = `UPDATE ${TABLE} SET doc_status = 'releasing', doc_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ? AND doc_status = 'request_release'`;
  const result = stmt(db, sql).run(requireInt('doc_id', id));
  return result.changes > 0;
}, 'documents.claimRelease');
export const markDocumentReadyToExtract = (db, id) => dbExec(() => {
  // Allowed source states for manual process trigger
  const allowedStatuses = ['uploaded', 'processed_extract_failed', 'processed_extract_success'];
  const placeholders = allowedStatuses.map(() => '?').join(',');
  
  const sql = `UPDATE ${TABLE} SET doc_status = 'ready_to_extract', doc_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ? AND doc_status IN (${placeholders})`;
  const result = stmt(db, sql).run(requireInt('doc_id', id), ...allowedStatuses);
  return result.changes > 0;
}, 'documents.markReady');

// Custom - get currently processing document for monitoring
export const getDocumentProcessing = (db) => dbExec(() => {
  const sql = `SELECT ${PK}, doc_ext_id, doc_filename, doc_status, doc_processing_progress, doc_processing_history
               FROM ${TABLE} WHERE doc_status = 'processing_extract' ORDER BY doc_updated_at DESC LIMIT 1`;
  const row = stmt(db, sql).get();
  return fromJson(row, JSON_FIELDS);
}, 'documents.getProcessing');

// Custom - batch update document context (sets ctxt_id for multiple documents)
export const batchUpdateDocumentContext = (db, docIds, contextId) => dbExec(() => {
  const ids = docIds.map((id) => requireInt('doc_id', id));
  const ctxId = contextId === null ? null : requireInt('context_id', contextId);
  // Record before-images per doc so the change log (and UI glow) sees each row.
  const beforeRows = stmt(db, `SELECT ${PK} AS doc_id, ctxt_id FROM ${TABLE} WHERE ${PK} IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const sql = `UPDATE ${TABLE} SET ctxt_id = ?, doc_updated_at = CURRENT_TIMESTAMP WHERE ${PK} IN (${ids.map(() => '?').join(',')})`;
  const result = stmt(db, sql).run(ctxId, ...ids);
  const ctx = getActorContext() ?? {};
  for (const row of beforeRows) {
    if (row.ctxt_id === ctxId) continue; // no actual change
    const after = stmt(db, `SELECT * FROM ${TABLE} WHERE ${PK} = ?`).get(row.doc_id) ?? null;
    recordChange(db, {
      table: TABLE, rowId: row.doc_id, op: 'update',
      before: { doc_id: row.doc_id, ctxt_id: row.ctxt_id },
      after,
    }, ctx);
  }
  return { docsUpdated: result.changes };
}, 'documents.batchUpdateContext');

// Custom - batch update document timestamp for multiple documents
export const batchUpdateDocumentTimestamp = (db, docIds, timestamp) => dbExec(() => {
  const ids = docIds.map((id) => requireInt('doc_id', id));
  const ts = timestamp === null ? null : timestamp;
  const sql = `UPDATE ${TABLE} SET doc_timestamp = ?, doc_updated_at = CURRENT_TIMESTAMP WHERE ${PK} IN (${ids.map(() => '?').join(',')})`;
  const result = stmt(db, sql).run(ts, ...ids);
  return { docsUpdated: result.changes };
}, 'documents.batchUpdateTimestamp');

// Custom - batch update config: timestamp for all docs, trace_profile (stored in
// doc_processing_options) only for docs whose doc_source_type is 'trace'.
// Returns per-group counts so the API can report skipped non-trace docs.
export const batchUpdateDocumentConfig = (db, docIds, { timestamp, traceProfile }) => dbExec(() => {
  const ids = docIds.map((id) => requireInt('doc_id', id));
  if (ids.length === 0) return { docsUpdated: 0, traceDocsUpdated: 0, traceDocsSkipped: 0 };

  let docsUpdated = 0;
  if (timestamp !== undefined) {
    const ts = timestamp === null ? null : timestamp;
    const tsResult = stmt(db, `UPDATE ${TABLE} SET doc_timestamp = ?, doc_updated_at = CURRENT_TIMESTAMP WHERE ${PK} IN (${ids.map(() => '?').join(',')})`).run(ts, ...ids);
    docsUpdated = tsResult.changes;
  }

  let traceDocsUpdated = 0;
  let traceDocsSkipped = 0;
  if (traceProfile !== undefined) {
    const profileName = traceProfile === null ? null : String(traceProfile);
    const rows = stmt(db, `SELECT ${PK} AS id, doc_source_type, doc_processing_options FROM ${TABLE} WHERE ${PK} IN (${ids.map(() => '?').join(',')})`).all(...ids);
    for (const row of rows) {
      if (row.doc_source_type !== 'trace') {
        traceDocsSkipped += 1;
        continue;
      }
      const opts = fromJson(row, ['doc_processing_options']).doc_processing_options || {};
      const next = { ...opts, trace_profile: profileName };
      stmt(db, `UPDATE ${TABLE} SET doc_processing_options = ?, doc_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ?`).run(JSON.stringify(next), row.id);
      traceDocsUpdated += 1;
    }
  }

  return { docsUpdated, traceDocsUpdated, traceDocsSkipped };
}, 'documents.batchUpdateConfig');

