import { listAllMentalModels } from '../../services/hindsight/mental-models.js';
import { refreshMentalModel } from '../../services/hindsight/mental-models.js';
import { listNodes, getNode, listEdges, getEdge, upsertNode, upsertEdge } from '../../db/crud/contextual-graph.js';
import { buildDirectedEdgeId } from './identity.js';
import { contentHash } from './normalize-model-output.js';
import { applyModelOutput } from './apply-model-output.js';
import { createLogger } from '../../utils/logger.js';
import { stripModelRefsFromProperties } from './graph-model-refs.js';
import { toEnvelopeWithFallback, isEnvelopeEmpty } from './to-envelope.js';
import { deriveEdgeContextEdges } from './table-to-edges.js';

const logger = createLogger('contextual-graph-refresh-patches');

function buildKnownCatalog(db, serverId, bankId) {
  const nodesResult = listNodes(db, serverId, bankId, { limit: 100000 });
  const nodes = nodesResult?.success ? nodesResult.data : [];
  const catalog = new Map();
  for (const node of nodes) {
    catalog.set(node.cgn_id, {
      id: node.cgn_id,
      name: node.properties?.display_name || node.cgn_id,
      type: node.properties?.type,
    });
  }
  return catalog;
}

function getModelContent(model, knownCatalog) {
  const reflectResponse = model?.reflect_response;
  if (!reflectResponse) {
    // No reflect response at all means the model is still building or has never
    // been run. Treat as pending, not as an error.
    return { envelope: null, usedFallback: false };
  }

  const { envelope, usedFallback } = toEnvelopeWithFallback(reflectResponse, {
    knownCatalog,
    preserveParallelEdges: true,
  });

  if (usedFallback) {
    logger.debug('Using content fallback for contextual mental model', {
      extId: model?.id,
    });
  }

  if (!isEnvelopeEmpty(envelope)) {
    return { envelope, usedFallback };
  }

  if (!('structured_output' in reflectResponse)) {
    // A reflect_response without structured_output means the model was run under an
    // older config (e.g. before response_schema was added). It needs a re-run under
    // the current schema, not a hard failure.
    return { envelope: null, usedFallback };
  }

  throw new Error(`Mental model ${model?.id} has malformed reflect_response.structured_output`);
}

function getModelContentHashSource(model) {
  // Hash the canonical structured output. Schema changes are intentionally
  // treated as model changes and will re-trigger application.
  return JSON.stringify(model?.reflect_response?.structured_output || '');
}

function buildLocalModel(model, scope) {
  const modelExtId = scope?.ref?.model_ext_id;
  if (!modelExtId) {
    throw new Error('Cannot build local model without a known template ext_id');
  }
  return {
    mm_ext_id: model.id,
    mm_name: model.name || model.id,
    model_ext_id: modelExtId,
    scope: scope?.ref?.scope,
  };
}

function edgeContentEqual(props, modelEdge) {
  const label = modelEdge.label ?? '';
  const detail = modelEdge.detail ?? '';
  return (props.label ?? '') === label && (props.detail ?? '') === detail;
}

/**
 * Compare the normalized model output against the current working-graph state.
 * Returns true when the working graph does not match the model (i.e. should apply).
 *
 * Divergence is checked generically based on which envelope fields the model
 * produced, not on hardcoded role-specific mappings. Narrative is compared
 * against node.summary; tables are compared against node.capabilities; graph
 * edges are looked up in the working graph by endpoints and content.
 *
 * @param {object} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {{type: 'node'|'edge', id: string, ref: object}} scope
 * @param {object} output - normalized model output
 * @returns {boolean}
 */
function hasDivergence(db, serverId, bankId, scope, output) {
  const effective = deriveEdgeContextEdges(output);
  const firstNarrative = output.narratives?.[0]?.narrative ?? '';
  // Empty output = nothing to apply
  if (!firstNarrative && effective.edges.length === 0 && output.tables.length === 0) {
    return false;
  }

  if (scope.type === 'node') {
    // Node-scoped models no longer persist summary/capabilities, so we only
    // need to check graph-edge divergence (e.g. edge-ctx models whose ref is
    // attached to an endpoint node).
    if (effective.edges.length > 0) {
      for (const modelEdge of effective.edges) {
        if (!modelEdge.from || !modelEdge.to || !modelEdge.type) continue;
        const edgeId = buildDirectedEdgeId(modelEdge.from, modelEdge.to, modelEdge.type, modelEdge.label, 'edge-ctx', modelEdge.detail);
        const existing = getEdge(db, serverId, bankId, edgeId);
        if (!existing?.success || !existing.data) return true;
        const props = existing.data.cge_properties || {};
        if (!edgeContentEqual(props, modelEdge)) return true;
      }
    }

    return false;
  }

  if (scope.type === 'edge') {
    if (effective.edges.length === 0) return true;

    for (const modelEdge of effective.edges) {
      if (!modelEdge.from || !modelEdge.to || !modelEdge.type) continue;
      const edgeId = buildDirectedEdgeId(modelEdge.from, modelEdge.to, modelEdge.type, modelEdge.label, 'edge-ctx', modelEdge.detail);
      const existing = getEdge(db, serverId, bankId, edgeId);
      if (!existing?.success || !existing.data) return true;
      const props = existing.data.cge_properties || {};
      if (!edgeContentEqual(props, modelEdge)) return true;
    }
    return false;
  }

  // Unknown scope type: if there is any output, consider diverged
  return true;
}

/**
 * Extract all contextual-graph model_refs attached to nodes and edges in the bank.
 *
 * @returns {Map<string, {type: 'node'|'edge', id: string, ref: object}>}
 */
export function extractModelRefsFromDb(db, serverId, bankId) {
  const byExtId = new Map();

  const nodesResult = listNodes(db, serverId, bankId, { limit: 100000 });
  const nodes = nodesResult?.success ? nodesResult.data : [];
  for (const node of nodes) {
    const refs = node.properties?.provenance?.model_refs || [];
    for (const ref of refs) {
      if (!ref?.ext_id) continue;
      byExtId.set(ref.ext_id, { type: 'node', id: node.cgn_id, ref, node });
    }
  }

  const edgesResult = listEdges(db, serverId, bankId, { limit: 100000 });
  const edges = edgesResult?.success ? edgesResult.data : [];
  for (const edge of edges) {
    const refs = edge.cge_properties?.provenance?.model_refs || [];
    for (const ref of refs) {
      if (!ref?.ext_id) continue;
      byExtId.set(ref.ext_id, { type: 'edge', id: edge.cge_id, ref, edge });
    }
  }

  return byExtId;
}

function updateRefOnScope(db, serverId, bankId, scope, ref, timestamp, refreshState = {}) {
  const { status, error, emptyEnvelope } = refreshState;
  const updatedRef = {
    ...ref,
    fetched_at: timestamp,
    attached_at: ref.attached_at || timestamp,
    last_refresh_at: timestamp,
  };
  if (status) {
    updatedRef.last_refresh_status = status;
    if (status === 'ok') {
      delete updatedRef.last_refresh_error;
      updatedRef.last_refresh_empty_envelope = emptyEnvelope === true;
    } else {
      delete updatedRef.last_refresh_empty_envelope;
      if (error) {
        updatedRef.last_refresh_error = error;
      }
    }
  }
  if (ref.content_hash) updatedRef.content_hash = ref.content_hash;

  if (scope.type === 'node') {
    const nodeResult = getNode(db, serverId, bankId, scope.id);
    const node = nodeResult?.success ? nodeResult.data : null;
    if (!node) return;
    scope.node = node;
    const provenance = { ...(node.properties?.provenance || {}) };
    const refs = provenance.model_refs || [];
    const idx = refs.findIndex((r) => r.ext_id === ref.ext_id);
    if (idx >= 0) {
      refs[idx] = updatedRef;
    } else {
      refs.push(updatedRef);
    }
    provenance.model_refs = refs;
    const properties = { ...node.properties, provenance, updated_at: timestamp };
    upsertNode(db, serverId, bankId, node.cgn_id, node.labels || [], properties);
    return;
  }

  const edgeResult = getEdge(db, serverId, bankId, scope.id);
  const edge = edgeResult?.success ? edgeResult.data : null;
  if (!edge) return;
  scope.edge = edge;
  const provenance = { ...(edge.cge_properties?.provenance || {}) };
  const refs = provenance.model_refs || [];
  const idx = refs.findIndex((r) => r.ext_id === ref.ext_id);
  if (idx >= 0) {
    refs[idx] = updatedRef;
  } else {
    refs.push(updatedRef);
  }
  provenance.model_refs = refs;
  const properties = { ...edge.cge_properties, provenance, updated_at: timestamp };
  upsertEdge(db, serverId, bankId, edge.cge_id, edge.cge_source_id, edge.cge_target_id, edge.cge_type, properties);
}

/**
 * Strip a single contextual model_ref from a node or edge when its remote model
 * no longer exists in Hindsight. We use stripModelRefsFromProperties so the same
 * empty-provenance cleanup rules apply.
 */
function stripModelRefOnScope(db, serverId, bankId, scope, extId, timestamp) {
  if (scope.type === 'node') {
    const nodeResult = getNode(db, serverId, bankId, scope.id);
    const node = nodeResult?.success ? nodeResult.data : null;
    if (!node) return;
    const nextProperties = stripModelRefsFromProperties(node.properties, new Set([extId]));
    if (!nextProperties) return;
    nextProperties.updated_at = timestamp;
    upsertNode(db, serverId, bankId, node.cgn_id, node.cgn_labels, nextProperties);
    return;
  }

  const edgeResult = getEdge(db, serverId, bankId, scope.id);
  const edge = edgeResult?.success ? edgeResult.data : null;
  if (!edge) return;
  const nextProperties = stripModelRefsFromProperties(edge.cge_properties, new Set([extId]));
  if (!nextProperties) return;
  nextProperties.updated_at = timestamp;
  upsertEdge(db, serverId, bankId, edge.cge_id, edge.cge_source_id, edge.cge_target_id, edge.cge_type, nextProperties);
}

/**
 * Refresh contextual-graph patches from Hindsight.
 *
 * Fetches mental models (detail=full) for every model_ref attached to the local
 * graph, compares normalized output against current working-graph state, and applies
 * only when they diverge. Disabled roles are skipped but still get fetched_at updated.
 *
 * If `rerunExtIds` is provided, the function asks Hindsight to regenerate those
 * models before fetching their content. This is the explicit step required when the
 * prompt/config changed: pushing a config update does not automatically produce new
 * content, so the caller must request a refresh for changed models.
 *
 * If `newlyDeployedExtIds` is provided, those models are skipped without error and
 * marked as `pending_build` on the local scope. They were just submitted to Hindsight
 * and are not expected to have usable content yet, so attempting to fetch would only
 * produce "can not read envelope" errors. The next refresh (or poll daemon) will
 * pick them up once they are ready.
 *
 * @param {object} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {object} [options]
 * @param {boolean} [options.dryRun=false] - when true, compare but do not apply.
 * @param {string[]} [options.rerunExtIds=[]] - ext_ids to refresh in Hindsight before fetch.
 * @param {string[]} [options.newlyDeployedExtIds=[]] - ext_ids that were just deployed and
 *   whose Hindsight content is not yet ready. They are skipped without error and marked
 *   as 'pending_build' on the local scope so a later refresh can fetch them.
 * @param {Function} [options.listAllMentalModels]
 * @param {Function} [options.refreshMentalModel]
 * @returns {Promise<{success: boolean, stats: object, error?: string}>}
 */
export async function refreshContextualGraphPatches(db, serverId, bankId, options = {}) {
  const dryRun = options.dryRun === true;
  const rerunExtIds = Array.isArray(options.rerunExtIds) ? options.rerunExtIds : [];
  const newlyDeployedExtIds = new Set(
    Array.isArray(options.newlyDeployedExtIds) ? options.newlyDeployedExtIds : [],
  );
  const timestamp = new Date().toISOString();
  const listModels = options.listAllMentalModels || listAllMentalModels;
  const refreshFn = options.refreshMentalModel || refreshMentalModel;

  const stats = {
    fetched: 0,
    matched: 0,
    skippedUnchanged: 0,
    skippedBuilding: 0,
    skippedPendingRerun: 0,
    skippedStaleRef: 0,
    skippedOutOfScopeEdges: 0,
    scopeMismatches: 0,
    strippedMissingRemote: 0,
    applied: 0,
    failed: 0,
    rerunRequested: 0,
    rerunCompleted: 0,
    rerunFailed: 0,
    rerunPending: 0,
    errors: [],
  };

  try {
    const localRefs = extractModelRefsFromDb(db, serverId, bankId);
    if (localRefs.size === 0) {
      return { success: true, stats };
    }

    // Mark any models that were deployed in this sync as still building. We do
    // this before the Hindsight list so we don't accidentally treat a missing
    // entry as a failure, and so the next refresh knows these need content.
    for (const extId of newlyDeployedExtIds) {
      const scope = localRefs.get(extId);
      if (!scope) continue;
      stats.skippedBuilding += 1;
      updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, {
        status: 'pending_build',
        error: 'Model is still building after initial deploy',
      });
    }

    // Track which reruns are still pending so we can skip them during this fetch
    // pass. A prompt/config change does not automatically regenerate content;
    // refreshMentalModel records a pending_operations row so the Hindsight poll
    // daemon monitors it. We do not inline-poll here; a later refresh (or daemon
    // pass) will fetch the new content once ready.
    const pendingRerunExtIds = new Set();

    // Explicitly request fresh Hindsight output for models whose config just changed.
    // Mental-model refresh is long-running and async; refreshMentalModel records a
    // pending_operations row so the existing Hindsight poll daemon monitors it.
    for (const extId of rerunExtIds) {
      if (!localRefs.has(extId)) continue;
      stats.rerunRequested += 1;
      const refreshResult = await refreshFn(serverId, bankId, extId);
      if (!refreshResult.success) {
        stats.rerunFailed += 1;
        stats.errors.push({ extId, error: refreshResult.error, phase: 'rerun' });
        logger.error('Failed to queue contextual mental model re-run', { extId, error: refreshResult.error });
        continue;
      }

      // If the refresh already completed synchronously (unusual, but possible if
      // Hindsight returns a terminal status), reflect that. Otherwise mark it as
      // pending and skip reading its content in this pass; it is not expected to
      // have usable output yet under the new config.
      if (['completed', 'success', 'done'].includes(refreshResult.status)) {
        stats.rerunCompleted += 1;
      } else {
        stats.rerunPending += 1;
        pendingRerunExtIds.add(extId);
        const scope = localRefs.get(extId);
        updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, {
          status: 'pending_refresh',
          error: 'Waiting for re-run to complete after config update',
        });
      }
    }

    // We now fetch whatever content is currently available. Re-run operations that
    // are still pending will not yet have fresh content; the caller can refresh
    // again once the daemon marks those operations completed.
    const listResult = await listModels(serverId, bankId, { detail: 'full' });
    if (!listResult.success) {
      return { success: false, error: listResult.error, stats };
    }

    const models = listResult.mentalModels || [];
    stats.fetched = models.length;
    const remoteExtIds = new Set(models.map((m) => m.id).filter(Boolean));

    const knownCatalog = buildKnownCatalog(db, serverId, bankId);

    // Detect local refs whose remote model no longer exists in Hindsight.
    // Exclude newly deployed / pending-rerun models because those are expected
    // to be missing from the list until Hindsight finishes building them.
    for (const [extId, scope] of localRefs) {
      if (remoteExtIds.has(extId)) continue;
      if (newlyDeployedExtIds.has(extId) || pendingRerunExtIds.has(extId)) continue;

      stats.strippedMissingRemote += 1;
      logger.info('Stripping local ref for missing remote contextual mental model', {
        extId,
        model_ext_id: scope.ref?.model_ext_id,
        scopeType: scope.type,
        scopeId: scope.id,
      });
      stripModelRefOnScope(db, serverId, bankId, scope, extId, timestamp);
    }

    for (const model of models) {
      const scope = localRefs.get(model.id);
      if (!scope) continue;
      stats.matched += 1;

      // Skip models that were just deployed or just queued for a config-driven re-run.
      // Their Hindsight content is not expected to be ready yet; they are already
      // marked pending_build / pending_refresh above.
      if (newlyDeployedExtIds.has(model.id) || pendingRerunExtIds.has(model.id)) {
        if (pendingRerunExtIds.has(model.id)) {
          stats.skippedPendingRerun += 1;
        }
        continue;
      }

      let modelContent;
      try {
        modelContent = getModelContent(model, knownCatalog);
      } catch (err) {
        stats.failed += 1;
        const error = `Missing structured output: ${err.message}`;
        stats.errors.push({ extId: model.id, error });
        updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, { status: 'error', error });
        logger.warn('Mental model has no structured output; treating as failed', { extId: model.id, error: err.message });
        continue;
      }

      const content = modelContent.envelope;
      const usedFallback = modelContent.usedFallback;

      if (content === null) {
        if (!model?.reflect_response) {
          // Model exists in Hindsight but has no reflect_response at all (still building
          // or never run). Skip it like a newly deployed model and let a later
          // refresh pick it up.
          stats.skippedBuilding += 1;
          updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, {
            status: 'pending_build',
            error: 'Model has no Hindsight reflect response yet',
          });
          logger.debug('Skipping mental model with no reflect_response', { extId: model.id });
          continue;
        }

        // reflect_response exists but structured_output is missing: the model config
        // is stale (e.g. response_schema was added after the last run). Queue a
        // rebuild under the current config and skip it in this pass.
        stats.rerunRequested += 1;
        const refreshResult = await refreshFn(serverId, bankId, model.id);
        if (!refreshResult.success) {
          stats.rerunFailed += 1;
          stats.failed += 1;
          const error = refreshResult.error || 'Failed to queue refresh for stale mental model';
          stats.errors.push({ extId: model.id, error, phase: 'rerun' });
          updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, { status: 'error', error });
          logger.error('Failed to queue contextual mental model re-run after stale schema', { extId: model.id, error });
          continue;
        }

        if (['completed', 'success', 'done'].includes(refreshResult.status)) {
          stats.rerunCompleted += 1;
        } else {
          stats.rerunPending += 1;
        }
        stats.skippedPendingRerun += 1;
        updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, {
          status: 'pending_refresh',
          error: 'Waiting for re-run after response schema/config update',
        });
        logger.info('Queued re-run for stale mental model missing structured_output', { extId: model.id, status: refreshResult.status });
        continue;
      }

      // Hash the canonical structured output when available; when falling back to
      // content, hash the effective envelope so content changes are detected.
      const hashSource = usedFallback ? JSON.stringify(content) : getModelContentHashSource(model);
      const newHash = contentHash(hashSource);

      // Pass a consistent envelope to applyModelOutput so the content_hash it
      // stores matches the hash we compute above from reflect_response.structured_output.
      const raw = JSON.stringify(content);
      const output = { ...content, raw };

      // Dry-run still fetches and normalizes, but never applies.
      if (dryRun) {
        updateRefOnScope(db, serverId, bankId, scope, { ...scope.ref, content_hash: newHash }, timestamp, { status: 'ok', emptyEnvelope: isEnvelopeEmpty(output) });
        continue;
      }
      if (!output.graph || typeof output.graph !== 'object') {
        stats.failed += 1;
        const error = 'Mental model structured output is missing a valid graph';
        stats.errors.push({ extId: model.id, error });
        updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, { status: 'error', error });
        logger.warn(error, { extId: model.id });
        continue;
      }

      const modelExtId = scope.ref?.model_ext_id;
      const roleScope = modelExtId
        ? (db.prepare('SELECT mm_derivation_scope FROM mental_models WHERE mm_ext_id = ?').get(modelExtId)?.mm_derivation_scope || null)
        : null;
      const derivedScope = scope.ref?.scope?.source_id ? 'edge'
        : scope.ref?.scope?.seed_id ? 'seed'
        : scope.ref?.scope?.node_id ? 'node'
        : null;
      const graphRole = (roleScope === 'edge' || roleScope === 'seed' || derivedScope === 'edge' || derivedScope === 'seed')
        || String(modelExtId || '').startsWith('edge-ctx-')
        || String(modelExtId || '').startsWith('discover-');

      const oldHash = scope.ref.content_hash;
      const hashChanged = !oldHash || oldHash !== newHash;
      const diverged = hasDivergence(db, serverId, bankId, scope, output);

      logger.debug('Evaluating contextual mental model', {
        extId: model.id,
        model_ext_id: scope.ref?.model_ext_id,
        roleScope,
        graphRole,
        scopeType: scope.type,
        scopeId: scope.type === 'edge' ? `${scope.ref.scope?.source_id}|${scope.ref.scope?.target_id}` : scope.ref.scope?.node_id,
        oldHash,
        newHash,
        hashChanged,
        diverged,
        modelEdges: output.graph?.edges?.length ?? 0,
        modelNodes: output.graph?.nodes?.length ?? 0,
      });

      if (!hashChanged && !diverged) {
        logger.debug('Skipping unchanged contextual mental model', {
          extId: model.id,
          reason: 'hash_unchanged_and_no_divergence',
        });
        stats.skippedUnchanged += 1;
        updateRefOnScope(db, serverId, bankId, scope, { ...scope.ref, content_hash: newHash, fetched_at: timestamp }, timestamp, { status: 'ok', emptyEnvelope: isEnvelopeEmpty(output) });
        continue;
      }

      // A changed hash on a graph-role model means the generated graph content
      // itself changed, even if the structural divergence check failed to notice
      // (e.g. parallel-edge rewording, property changes). Node-only roles with no
      // graph impact just need their metadata refreshed.
      if (hashChanged && !diverged && !graphRole) {
        logger.debug('Skipping narrative-only contextual mental model', {
          extId: model.id,
          reason: 'hash_changed_but_not_graph_role',
        });
        stats.skippedUnchanged += 1;
        updateRefOnScope(db, serverId, bankId, scope, { ...scope.ref, content_hash: newHash, fetched_at: timestamp }, timestamp, { status: 'ok', emptyEnvelope: isEnvelopeEmpty(output) });
        continue;
      }

      logger.debug('Applying contextual mental model', {
        extId: model.id,
        reason: hashChanged ? (diverged ? 'hash_changed_and_diverged' : 'hash_changed_graph_role') : 'diverged',
        graphRole,
      });

      const localModel = buildLocalModel(model, scope);
      const applyResult = await applyModelOutput(db, serverId, bankId, localModel, output, { now: timestamp });
      logger.debug('Contextual mental model apply result', {
        extId: model.id,
        success: applyResult.success,
        code: applyResult.code,
        edgeResult: applyResult.edgeResult,
        nodeResult: applyResult.nodeResult,
      });
      if (!applyResult.success) {
        // If the model's backing node/edge is gone, treat it as a stale ref rather
        // than a hard failure. The sync-config stage still patches trigger config,
        // but we can't apply output until the node/edge is restored or the ref is
        // removed. This avoids repeated failure churn every refresh cycle.
        if (applyResult.code === 'NODE_NOT_FOUND' || applyResult.code === 'BAD_SCOPE') {
          stats.skippedStaleRef += 1;
          updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, {
            status: 'stale_ref',
            error: applyResult.error,
          });
          logger.warn('Skipping stale contextual model ref; backing node/edge is missing', {
            extId: model.id,
            model_ext_id: scope.ref?.model_ext_id,
            code: applyResult.code,
          });
          continue;
        }

        stats.failed += 1;
        const error = applyResult.error || applyResult.code || 'apply failed';
        stats.errors.push({ extId: model.id, error: applyResult.error, code: applyResult.code });
        updateRefOnScope(db, serverId, bankId, scope, scope.ref, timestamp, { status: 'error', error });
        logger.error('Failed to apply contextual model output', { extId: model.id, error: applyResult.error });
        continue;
      }

      // Record the new content hash + fetched_at on the scope.
      const skippedOutOfScope = applyResult.applied?.skippedOutOfScope || 0;
      if (skippedOutOfScope > 0) {
        stats.skippedOutOfScopeEdges += skippedOutOfScope;
        logger.info('Skipped out-of-skeleton edges from edge-ctx model', {
          extId: model.id,
          skippedOutOfScope,
        });
      }
      const scopeMismatches = applyResult.applied?.scopeMismatches || [];
      if (scopeMismatches.length > 0) {
        stats.scopeMismatches += scopeMismatches.length;
        stats.errors.push({ extId: model.id, error: `skipped ${scopeMismatches.length} out-of-scope edge(s)`, code: 'SCOPE_MISMATCH', mismatches: scopeMismatches });
        logger.warn('edge-ctx model emitted out-of-scope edges; skipped (in-pair edges applied)', {
          extId: model.id,
          skipped: scopeMismatches.length,
          mismatches: scopeMismatches,
        });
      }
      const updatedRef = { ...scope.ref, content_hash: newHash, fetched_at: timestamp, attached_at: scope.ref.attached_at || timestamp };
      updateRefOnScope(db, serverId, bankId, scope, updatedRef, timestamp, { status: 'ok', emptyEnvelope: isEnvelopeEmpty(output) });
      stats.applied += 1;
      logger.debug('Applied contextual mental model', {
        extId: model.id,
        edgeResult: applyResult.edgeResult,
        nodeResult: applyResult.nodeResult,
      });
    }

    return { success: true, stats };
  } catch (err) {
    logger.error('refreshContextualGraphPatches failed', { serverId, bankId, error: err.message });
    return { success: false, error: err.message, stats };
  }
}
