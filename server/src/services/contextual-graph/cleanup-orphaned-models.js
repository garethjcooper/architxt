import { createLogger } from '../../utils/logger.js';
import { extractModelRefsFromDb } from './graph-model-refs.js';
import { deleteMentalModel } from '../hindsight/mental-models.js';
import { clearLocalModelData } from './cleanup-disallowed-models.js';
import { deriveSpecForRef } from './specs.js';
import { CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS, templateExtIdMatches } from './template-models.js';

const logger = createLogger('contextual-graph-orphan-cleanup');

/**
 * Template ext_ids that may participate in contextual-graph patches. Derived
 * from the template mental models themselves (plus the hard-coded system
 * constants) so this does not depend on the legacy template_roles table.
 */
function getContextualTemplateExtIds(db) {
  const ids = new Set(Object.values(CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS));
  try {
    const rows = db
      .prepare(`SELECT DISTINCT mm_ext_id AS ext_id FROM mental_models WHERE mm_is_template = 'true' AND mm_derivation_scope IN ('node','edge') AND mm_ext_id IS NOT NULL`)
      .all();
    for (const r of rows) if (r.ext_id) ids.add(r.ext_id);
  } catch {
    // table/column missing in older schemas — fall back to the constants
  }
  return ids;
}

/**
 * Delete contextual-graph mental models that still exist locally (and/or in
 * Hindsight) but whose backing node/edge/seed no longer qualifies for a spec.
 *
 * This is the attachment-based cleanup half of the sync lifecycle:
 * - After importing the latest skeleton from Hindsight, every local model_ref is
 *   re-derived with `deriveSpecForRef`.
 * - If the backing node/edge is missing, the node became a candidate, or the edge
 *   was demoted/disconnected, the spec returns `null` and we remove the model.
 * - We delete from Hindsight and strip/clear local applied data in the same way
 *   `cleanupDisallowedModels` does.
 *
 * This catches the "edge role model created in error / no longer attached" case
 * that disallowed-role cleanup cannot.
 *
 * @param {Object} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {Object} [options]
 * @param {Function} [options.deleteFromHindsight] - override for testing
 * @returns {Promise<{success: boolean, deleted?: string[], failed?: {ext_id: string, error: string}[], cleared?: {nodes: number, edges: number}, skipped?: number, error?: string, code?: string}>}
 */
export async function cleanupOrphanedModels(db, serverId, bankId, options = {}) {
  if (!serverId || !bankId) {
    return { success: false, error: 'server_id and bank_id are required', code: 'MISSING_PARAMS' };
  }

  const knownTemplateExtIds = getContextualTemplateExtIds(db);

  // Extract only refs for known contextual templates (by model_ext_id, or by
  // ext_id prefix for derived instances without a resolved model_ext_id).
  const refs = await extractModelRefsFromDb(db, serverId, bankId, {
    filterFn: ({ model_ext_id, ext_id }) => {
      if (model_ext_id && knownTemplateExtIds.has(model_ext_id)) return true;
      // A ref with a model_ext_id matches when it is a derived instance of that
      // template (placeholders replaced), with a legacy prefix fallback for
      // old refs whose shape predates strict placeholder ids.
      if (model_ext_id) {
        return templateExtIdMatches(String(model_ext_id), String(ext_id || ''))
          || String(ext_id || '').startsWith(String(model_ext_id).split('{')[0]);
      }
      // No model_ext_id: match any known template, strictly or by legacy prefix.
      return ext_id != null && [...knownTemplateExtIds].some((t) => (
        templateExtIdMatches(t, String(ext_id)) || String(ext_id).startsWith(t.split('-{')[0] + '-')
      ));
    },
  });

  const orphanedExtIds = new Set();
  const keepExtIds = new Set();

  for (const extId of refs.extIds) {
    const ref = refs.byExtId.get(extId);
    const spec = await deriveSpecForRef(db, serverId, bankId, ref);
    if (!spec) {
      orphanedExtIds.add(extId);
    } else {
      keepExtIds.add(extId);
    }
  }

  logger.info('Cleaning up orphaned contextual models', {
    serverId,
    bankId,
    totalRefs: refs.extIds.length,
    orphaned: orphanedExtIds.size,
    kept: keepExtIds.size,
  });

  const deleteFn = options.deleteFromHindsight || deleteMentalModel;

  const deleted = [];
  const failed = [];
  for (const extId of orphanedExtIds) {
    const result = await deleteFn(serverId, bankId, extId);
    if (result.success) {
      deleted.push(extId);
    } else {
      failed.push({ ext_id: extId, error: result.error });
    }
  }

  // Always strip local refs and generated data for ids we attempted to delete,
  // matching the disallowed-cleanup behavior.
  const cleared = await clearLocalModelData(db, serverId, bankId, orphanedExtIds, refs);

  return {
    success: true,
    deleted,
    failed,
    cleared,
    skipped: keepExtIds.size,
  };
}

/**
 * Convenience predicate used by the sync job to decide whether a remote model
 * id is an orphan based solely on whether a matching local ref would re-derive.
 * Currently unused, but exposed for future stages that need to reason about
 * remote-only orphan state.
 */
export async function isOrphanedExtId(db, serverId, bankId, extId, _options = {}) {
  const knownTemplateExtIds = getContextualTemplateExtIds(db);

  const refs = await extractModelRefsFromDb(db, serverId, bankId, {
    filterFn: ({ ext_id: id, model_ext_id }) => {
      if (model_ext_id && knownTemplateExtIds.has(model_ext_id)) return id === extId;
      if (model_ext_id) {
        return String(id || '') === extId
          || templateExtIdMatches(String(model_ext_id), String(id || ''))
          || String(id || '').startsWith(String(model_ext_id).split('{')[0]);
      }
      return [...knownTemplateExtIds].some((t) => (
        String(id || '') === extId
        || templateExtIdMatches(t, String(id || ''))
        || String(id || '').startsWith(t.split('-{')[0] + '-')
      ));
    },
  });

  if (!refs.byExtId.has(extId)) {
    // No local ref exists; we cannot determine attachment without a remote
    // lookup. Treat as not an orphan to avoid deleting user mental models.
    return false;
  }

  const ref = refs.byExtId.get(extId);
  const spec = await deriveSpecForRef(db, serverId, bankId, ref);
  return spec === null;
}
