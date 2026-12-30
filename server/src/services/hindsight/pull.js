/**
 * Hindsight Pull Service
 *
 * Pulls a document from a Hindsight server into architxt.
 * Handles both sync (existing architxt doc) and new (no existing doc).
 */

import { createLogger } from '../../utils/logger.js';
import { getDocument as getHindsightDocument } from './documents.js';
import { db } from '../../db/connection.js';
import {
  getDocument as getArchitxtDocument,
  createDocument,
  updateDocument,
  getDocumentByExtId,
} from '../../db/crud/documents.js';
import { addDocumentTag, removeAllDocumentTags } from '../../db/crud/document-tags.js';
import { getOrCreateTagByName } from '../../db/crud/tags.js';
import { addDocumentMetadata, removeAllDocumentMetadata } from '../../db/crud/document-metadata.js';
import { getMetadataByKeyValue, getSystemMetadataByKey, createMetadata, RESERVED_METADATA_KEYS } from '../../db/crud/metadata.js';
import { getOrCreateContextByDesc } from '../../db/crud/contexts.js';
import {
  stripSystemContextPreamble,
  systemContextForSourceType,
} from '../trace/system-context.js';
import { effectiveDocSourceType } from '../../db/crud/documents.js';
import { writeToStorage } from '../../utils/file-helpers.js';
import { config } from '../../config.js';

const logger = createLogger('hindsight-pull');

/**
 * Resolve or create a context by description string.
 * Returns the context_id (number) or null on failure.
 */
function resolveContextId(contextDesc) {
  const cleaned = stripSystemContextPreamble(contextDesc).user;
  if (!cleaned) return null;

  const result = getOrCreateContextByDesc(db, cleaned);
  if (!result.success || !result.data) {
    logger.error('resolveContextId: failed', { contextDesc, error: result.error, code: result.code });
    return null;
  }
  return result.data;
}

function syncDocumentTags(docId, tagNames) {
  // Wipe existing junctions first
  removeAllDocumentTags(db, docId);

  if (!tagNames || tagNames.length === 0) return;

  for (const tagName of tagNames) {
    const tagResult = getOrCreateTagByName(db, tagName, 'import');
    if (!tagResult.success || !tagResult.data) {
      logger.warn('syncDocumentTags: tag creation failed', { tagName, error: tagResult.error, code: tagResult.code });
      continue; // skip for this document, but keep processing others
    }
    addDocumentTag(db, docId, tagResult.data);
  }
}

/**
 * Sync metadata for a document.
 * Deletes existing metadata relationships, then creates/applies new metadata.
 * Uses getMetadataByKeyValue CRUD helper to avoid the LIMIT 100 truncation in listMetadata().
 */
function syncDocumentMetadata(docId, metadataObj) {
  // Wipe existing junctions first
  removeAllDocumentMetadata(db, docId);

  if (!metadataObj || Object.keys(metadataObj).length === 0) return;

  const reservedSet = new Set(RESERVED_METADATA_KEYS);

  for (const [key, value] of Object.entries(metadataObj)) {
    const valStr = value !== null && value !== undefined ? String(value) : '';

    let metaId;
    if (reservedSet.has(key)) {
      // Reserved keys are system presets: never create a duplicate row —
      // link the document to the existing system row by key. The live value
      // is computed per-document by DOCUMENT_FIELD_EXPANDERS.
      const sysResult = getSystemMetadataByKey(db, key);
      const sysRow = sysResult.success ? sysResult.data : null;
      if (sysRow) {
        metaId = sysRow.meta_id;
      } else {
        logger.warn('syncDocumentMetadata: no system row for reserved key — skipping', { key });
        continue;
      }
    } else {
      // Lookup existing entry by BOTH key AND value (composite identity for junction table)
      const existingResult = getMetadataByKeyValue(db, key, valStr);
      const existing = existingResult.success ? existingResult.data : null;

      if (existing) {
        metaId = existing.meta_id;
      } else {
        const metaResult = createMetadata(db, {
          meta_key: key,
          meta_value: valStr,
          meta_generated_by: 'import' // must satisfy CHECK IN ('user','import')
        });
        metaId = metaResult.success && metaResult.data ? metaResult.data : null;
        if (!metaId) {
          logger.warn('syncDocumentMetadata: metadata creation failed', { key, value: valStr, error: metaResult.error, code: metaResult.code });
          continue; // skip for this document, but keep processing others
        }
      }
    }
    addDocumentMetadata(db, docId, metaId);
  }
}

/**
 * Pull a single document from Hindsight into architxt.
 *
 * @param {number} serverId - Hindsight server ID
 * @param {string} bankId - Hindsight bank ID
 * @param {string} documentId - Hindsight document ID (ext_id)
 * @returns {Promise<{success: boolean, document?: Object, error?: string, created: boolean}>}
 *   created: true if a new document was inserted, false if an existing one was updated.
 */
export async function pullDocument(serverId, bankId, documentId) {
  logger.info('Pulling document from Hindsight', { serverId, bankId, documentId });

  // 1. Fetch full document from Hindsight
  const hindsightResult = await getHindsightDocument(serverId, bankId, documentId);
  if (!hindsightResult.success) {
    logger.error('Hindsight getDocument failed', { serverId, bankId, documentId, error: hindsightResult.error });
    return { success: false, error: hindsightResult.error };
  }

  const h = hindsightResult.document;
  logger.debug('Hindsight document fetched', {
    id: h.id,
    hasOriginalText: !!h.original_text,
    textLength: h.original_text?.length
  });

  // Extract filename from Hindsight data (filename > title > name > doc-id fallback)
  // Guard against IDs that already end with .md to avoid .md.md growth on re-import.
  function ensureMdExtension(name) {
    if (!name) return 'source.md';
    if (/\.md$/i.test(name)) return name;
    return `${name}.md`;
  }
  const hindsightFilename = ensureMdExtension(h.filename || h.title || h.name || h.id);

  // 2. Check if this ext_id already exists in Architxt
  const extIdResult = getDocumentByExtId(db, h.id);
  const existingDocId = extIdResult.success && extIdResult.data ? extIdResult.data.doc_id : null;

  // 3. Resolve context from retain_params.context
  const contextId = resolveContextId(h.retain_params?.context || null);

  // 4. Determine event_date / timestamp
  const rawDate = h.retain_params?.event_date;
  const docTimestamp = (rawDate === null || rawDate === undefined || rawDate === '') ? null : rawDate;

  if (existingDocId) {
    // === SYNC EXISTING DOCUMENT ===
    logger.info('Syncing existing architxt document', { docId: existingDocId, extId: h.id });

    // System context FK is immutable per document — set it if missing, from
    // the effective source type (pull never changes an existing assignment).
    const existingRow = getDocumentByExtId(db, h.id);
    const sourceType = existingRow.success && existingRow.data
      ? effectiveDocSourceType(db, existingDocId, existingRow.data.doc_source_type)
      : 'document';
    let docSystemCtxtId = null;
    const sysCtx = systemContextForSourceType(sourceType);
    if (sysCtx) {
      const row = db.prepare(`SELECT ctxt_id FROM contexts WHERE ctxt_desc = ? AND ctxt_generated_by = 'system'`).get(sysCtx.text);
      docSystemCtxtId = row ? row.ctxt_id : null;
    }

    // Build update data (only DB column names)
    const updateData = {
      doc_content: h.original_text || '',
      doc_content_hash: h.content_hash || null,
      doc_timestamp: docTimestamp,
      ctxt_id: contextId,
      doc_system_ctxt_id: docSystemCtxtId,
      doc_updated_at: h.updated_at || new Date().toISOString(),
      doc_filename: hindsightFilename,
    };

    updateDocument(db, existingDocId, updateData);

    // Sync tags and metadata (delete existing, re-apply)
    syncDocumentTags(existingDocId, h.tags || []);
    syncDocumentMetadata(existingDocId, h.document_metadata || null);

    const refreshedResult = getArchitxtDocument(db, existingDocId);
    const refreshed = refreshedResult.success && refreshedResult.data ? refreshedResult.data : null;
    logger.info('Existing document synced successfully', { docId: existingDocId });

    return { success: true, document: refreshed, created: false };
  }

  // === CREATE NEW DOCUMENT ===
  logger.info('Creating new architxt document from Hindsight', { extId: h.id });

  // 4a. Insert the document row first (without source_path since we need the doc_id)
  // System context FK from the taxonomy tag's source type (immutable), same as upload.
  const sourceTypeForNew = effectiveDocSourceType(db, null, 'document');
  // No doc yet — derive from the incoming tags if any carry a source type.
  let effectiveNew = sourceTypeForNew;
  const tagNames = h.tags || [];
  if (tagNames.length > 0) {
    const rows = db.prepare(
      `SELECT tag_source_type FROM tags WHERE tag_name IN (${tagNames.map(() => '?').join(',')})
       AND tag_kind = 'taxonomy' AND tag_parent_id IS NOT NULL
       AND tag_source_type IN ('document', 'trace', 'repository')`
    ).all(...tagNames);
    const precedence = { trace: 3, repository: 2, document: 1 };
    rows.sort((a, b) => (precedence[b.tag_source_type] || 0) - (precedence[a.tag_source_type] || 0));
    effectiveNew = rows[0]?.tag_source_type || effectiveNew;
  }
  const sysCtxNew = systemContextForSourceType(effectiveNew);
  let docSystemCtxtIdNew = null;
  if (sysCtxNew) {
    const row = db.prepare(`SELECT ctxt_id FROM contexts WHERE ctxt_desc = ? AND ctxt_generated_by = 'system'`).get(sysCtxNew.text);
    docSystemCtxtIdNew = row ? row.ctxt_id : null;
  }

  const newDocData = {
    doc_ext_id: h.id,
    doc_content: h.original_text || '',
    doc_content_hash: h.content_hash || null,
    doc_status: 'processed_extract_success',
    doc_generated_by: 'import',
    doc_source_type: effectiveNew,
    doc_system_ctxt_id: docSystemCtxtIdNew,
    doc_timestamp: docTimestamp,
    ctxt_id: contextId,
    doc_created_at: h.created_at || new Date().toISOString(),
    doc_updated_at: h.updated_at || new Date().toISOString(),
    doc_filename: hindsightFilename,
    doc_source_path: 'placeholder'
  };

  const createResult = createDocument(db, newDocData);
  const newDocId = createResult.success && createResult.data ? createResult.data : null;
  if (!newDocId) {
    logger.error('Failed to create document row', { extId: h.id, result: createResult });
    return { success: false, error: 'Failed to create document in database' };
  }
  logger.debug('Document row created', { docId: newDocId });

  // 4b. Write source file to disk using the Hindsight filename (preserves extension)
  const storagePath = config.storage?.path || './documents';
  const buffer = Buffer.from(h.original_text || '', 'utf-8');
  const sourcePath = await writeToStorage(buffer, storagePath, newDocId, hindsightFilename);
  logger.debug('Source file written', { docId: newDocId, sourcePath });

  // 4c. Update the document with the actual source_path
  updateDocument(db, newDocId, {
    doc_filename: hindsightFilename,
    doc_source_path: sourcePath
  });

  // 4d. Sync tags and metadata
  syncDocumentTags(newDocId, h.tags || []);
  syncDocumentMetadata(newDocId, h.document_metadata || null);

  const refreshedResult = getArchitxtDocument(db, newDocId);
  const refreshed = refreshedResult.success && refreshedResult.data ? refreshedResult.data : null;
  logger.info('New document created successfully', { docId: newDocId });

  return { success: true, document: refreshed, created: true };
}
