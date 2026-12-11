import {
  upsertNode,
  upsertEdge,
  listNodes,
  listEdges,
  getNode,
  getEdge,
  deleteEdge,
  deleteNode,
} from '../../db/crud/contextual-graph.js';
import { buildDirectedEdgeId, normalizeModelNodeId, modelNodeLookupKeys, stripDiscoveryPrefix } from './identity.js';
import { createLogger } from '../../utils/logger.js';
import { contentHash } from './normalize-model-output.js';

import { deriveEdgeContextEdges } from './table-to-edges.js';

function getModelScopeByExtId(db, extId) {
  try {
    return db.prepare('SELECT mm_derivation_scope FROM mental_models WHERE mm_ext_id = ?').get(extId)?.mm_derivation_scope || null;
  } catch {
    return null;
  }
}

const logger = createLogger('contextual-graph-apply-model-output');

/**
 * Build a model_ref entry for provenance.
 *
 * @param {object} model
 * @param {string} model.mm_ext_id
 * @param {string} rawContent
 * @param {string} [now]
 * @returns {object}
 */
function buildModelRef(model, rawContent, now = new Date().toISOString()) {
  return {
    model_ext_id: model.mm_ext_id,
    ext_id: model.mm_ext_id,
    scope: model.scope,
    attached_at: now,
    fetched_at: now,
    content_hash: contentHash(rawContent),
  };
}

function mergeModelRefs(currentRefs, newRef) {
  const existing = Array.isArray(currentRefs) ? currentRefs : [];
  const deduped = existing.filter((ref) => ref?.ext_id !== newRef.ext_id);
  return [...deduped, newRef];
}

/**
 * Apply a normalized contextual-graph model output to the working graph.
 *
 * @param {object} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {object} model - mental_model row from Hindsight-ish shape:
 *   mm_ext_id, mm_derivation_scope, mm_name, etc.
 * @param {object} output - unified envelope from Hindsight reflect_response.structured_output.
 * @param {object} [options]
 * @param {string} [options.now] - ISO timestamp override.
 * @returns {Promise<{success: boolean, applied: object, warnings?: string[], error?: string, code?: string}>}
 */
export async function applyModelOutput(db, serverId, bankId, model, output, options = {}) {
  const timestamp = options.now || now();
  const role = model.mm_ext_id;
  const scopeShape = model.scope?.source_id ? 'edge'
    : model.scope?.seed_id ? 'seed'
    : model.scope?.node_id ? 'node'
    : null;
  const roleScope = model.mm_derivation_scope
    || scopeShape
    || (model.model_ext_id ? getModelScopeByExtId(db, model.model_ext_id) : null)
    || (model.mm_ext_id ? getModelScopeByExtId(db, model.mm_ext_id) : null);

  try {
    if (roleScope === 'node') {
      // Node-scoped roles now only attach their model_ref to the target node;
      // legacy summary/capabilities fields are no longer persisted.
      return applyEntityNodeRef(db, serverId, bankId, model, output, timestamp);
    }
    if (roleScope === 'edge') {
      return applyEdgeContext(db, serverId, bankId, model, output, timestamp);
    }
    if (roleScope === 'seed' || roleScope === 'none' && String(role||'').startsWith('discover-')) {
      return applyDiscoveryContext(db, serverId, bankId, model, output, timestamp);
    }
    return { success: false, error: `Unknown template role scope: ${roleScope}`, code: 'UNKNOWN_ROLE_SCOPE' };
  } catch (err) {
    logger.error('Failed to apply model output', { serverId, bankId, role, extId: model.mm_ext_id, error: err.message });
    return { success: false, error: err.message, code: 'APPLY_FAILED' };
  }
}

function now() {
  return new Date().toISOString();
}

function applyEntityNodeRef(db, serverId, bankId, model, output, timestamp) {
  const nodeId = model.scope?.node_id;
  if (!nodeId) {
    return { success: false, error: 'Cannot resolve node id from entity model scope', code: 'BAD_SCOPE' };
  }

  const nodeResult = getNode(db, serverId, bankId, nodeId);
  if (!nodeResult?.success || !nodeResult.data) {
    return { success: false, error: `Node not found: ${nodeId}`, code: 'NODE_NOT_FOUND' };
  }
  const node = nodeResult.data;

  const modelRef = buildModelRef(model, output.raw, timestamp);
  const properties = {
    ...node.properties,
    provenance: {
      ...(node.properties?.provenance || {}),
      source: 'contextual-graph',
      model_refs: mergeModelRefs(node.properties?.provenance?.model_refs, modelRef),
      updated_at: timestamp,
    },
    updated_at: timestamp,
  };

  upsertNode(db, serverId, bankId, nodeId, node.labels || [], properties);

  return { success: true, applied: { nodeId } };
}

function applyEdgeContext(db, serverId, bankId, model, output, timestamp) {
  const sourceId = model.scope?.source_id;
  const targetId = model.scope?.target_id;
  if (!sourceId || !targetId) {
    return { success: false, error: 'Cannot resolve pair from edge-ctx model scope', code: 'BAD_SCOPE' };
  }

  // Edge-context models may return either a table (preferred) or the legacy
  // graph envelope. Normalize both into the same edge list.
  const effective = deriveEdgeContextEdges(output);

  // A well-formed envelope with no edge rows is a valid answer (e.g. an
  // edge model that can only produce narrative about the pair). Treat it as
  // a successful no-op: the stale generated edges are still removed below so
  // the graph converges to the model's current answer, and the model ref is
  // recorded as refreshed. Only a structurally malformed envelope fails.
  const envelopeIsWellFormed =
    output && typeof output === 'object'
    && (Array.isArray(output.tables) || (output.graph && typeof output.graph === 'object'));

  const warnings = [];
  if (effective.edges.length === 0 && !envelopeIsWellFormed) {
    return { success: false, error: 'edge-ctx model returned a malformed envelope', code: 'NO_EDGES' };
  }

  // Partition emitted edges against the model's scoped pair (either
  // orientation, since skeleton pairs are undirected). Models sometimes emit
  // "neighbourhood" rows touching other nodes; those are skipped and reported
  // in warnings AND in the result (scopeMismatches), never persisted and
  // never silently dropped. In-pair rows are still applied.
  const inPairEdges = [];
  const scopeMismatches = [];
  for (const modelEdge of effective.edges) {
    if (!modelEdge.from || !modelEdge.to || !modelEdge.type) continue;
    const inPair =
      (modelEdge.from === sourceId && modelEdge.to === targetId) ||
      (modelEdge.from === targetId && modelEdge.to === sourceId);
    if (inPair) {
      inPairEdges.push(modelEdge);
    } else {
      const entry = {
        from: modelEdge.from,
        to: modelEdge.to,
        type: modelEdge.type,
        label: modelEdge.label || null,
        scope: `${sourceId}|${targetId}`,
      };
      scopeMismatches.push(entry);
      warnings.push(
        `Skipping edge ${modelEdge.from}->${modelEdge.to} (${modelEdge.label || modelEdge.type}): endpoints do not match model scope ${sourceId}|${targetId}`,
      );
    }
  }
  if (scopeMismatches.length > 0) {
    logger.warn('edge-ctx model emitted out-of-scope edges; skipped', {
      extId: model.mm_ext_id,
      scope: `${sourceId}|${targetId}`,
      skipped: scopeMismatches.length,
      mismatches: scopeMismatches,
    });
  }
  if (inPairEdges.length === 0 && effective.edges.length > 0) {
    return {
      success: false,
      error: `edge-ctx model ${model.mm_ext_id} emitted no edges on its scope ${sourceId}|${targetId} (${scopeMismatches.length} out-of-scope rows)`,
      code: 'SCOPE_MISMATCH',
      scopeMismatches,
      warnings,
    };
  }
  effective.edges = inPairEdges;

  logger.debug('applyEdgeContext input source', {
    extId: model.mm_ext_id,
    source: effective.source,
    nodeCount: effective.nodes.length,
    edgeCount: effective.edges.length,
  });

  const allEdgesResult = listEdges(db, serverId, bankId, { limit: 10000 });
  const allEdges = allEdgesResult?.success ? allEdgesResult.data : [];
  const allNodesResult = listNodes(db, serverId, bankId, { limit: 10000 });
  const allNodes = allNodesResult?.success ? allNodesResult.data : [];
  const existingNodeIds = new Set(allNodes.map((n) => n.cgn_id));
  const nodeIdByModelId = buildNodeIdByModelIdMap(allNodes);

  const modelRef = buildModelRef(model, output.raw, timestamp);

  // Only skeleton-imported (Hindsight-provenance) nodes are in scope: an
  // emitted edge whose endpoints are not both in the imported skeleton can
  // never be anchored to a canonical hindsight-* edge, so it is skipped and
  // reported rather than persisted.
  const skeletonNodeIds = new Set(
    allNodes
      .filter((n) => n.cgn_properties?.provenance?.source === 'hindsight')
      .map((n) => n.cgn_id),
  );

  // Compute the set of node ids that are actually used as edge endpoints in the
  // model output. The contract requires every emitted node to be an endpoint.
  const endpointModelIds = new Set();
  for (const modelEdge of effective.edges) {
    if (modelEdge.from) endpointModelIds.add(modelEdge.from);
    if (modelEdge.to) endpointModelIds.add(modelEdge.to);
  }

  // Remove any directed edges previously produced by this edge-context model
  // so that each refresh yields a clean replacement rather than accumulating
  // stale or partially-overlapping edges. Undirected Hindsight skeleton edges
  // are intentionally excluded; they carry the model ref but are not generated
  // by the model output.
  const edgesToRemove = allEdges.filter((edge) => {
    if (edge.cge_type === null && edge.cge_properties?.directed === false) return false;
    const refs = edge.cge_properties?.provenance?.model_refs || [];
    return refs.some((ref) => ref?.ext_id === model.mm_ext_id);
  });
  for (const edge of edgesToRemove) {
    deleteEdge(db, serverId, bankId, edge.cge_id);
  }

  logger.debug('applyEdgeContext removed existing edges', {
    extId: model.mm_ext_id,
    removedCount: edgesToRemove.length,
    removedIds: edgesToRemove.map((e) => e.cge_id),
  });

  // Remove orphan nodes that were created by this edge-context model and are
  // no longer endpoints of any emitted edge. This prevents models from leaving
  // behind stale intermediaries when a refreshed output no longer references
  // them as endpoints.
  const remainingEdgesResult = listEdges(db, serverId, bankId, { limit: 10000 });
  const remainingEdges = remainingEdgesResult?.success ? remainingEdgesResult.data : [];
  const endpointIds = new Set();
  for (const edge of effective.edges) {
    if (edge.from) endpointIds.add(edge.from);
    if (edge.to) endpointIds.add(edge.to);
  }
  for (const edge of remainingEdges) {
    endpointIds.add(edge.cge_source_id);
    endpointIds.add(edge.cge_target_id);
  }

  let deletedNodes = 0;
  for (const node of allNodes) {
    const id = node.cgn_id;
    if (endpointIds.has(id)) continue;

    const provenance = node.cgn_properties?.provenance || {};
    if (provenance.source !== 'contextual-graph' || provenance.inferred !== 'edge-context') continue;

    const refs = provenance.model_refs || [];
    const hasThisRef = refs.some((ref) => ref?.ext_id === model.mm_ext_id);
    const hasOtherRefs = refs.some((ref) => ref?.ext_id && ref.ext_id !== model.mm_ext_id);
    if (!hasThisRef || hasOtherRefs) continue;

    deleteNode(db, serverId, bankId, id);
    deletedNodes += 1;
    existingNodeIds.delete(id);
  }

  // Ensure endpoint nodes emitted by the model exist in the working graph.
  // If a node is missing, create it from the model output so asserted edges have endpoints.
  // We always normalize model-emitted ids through buildNodeId so a bare
  // "demo-api" resolves to an existing "svc:demo-api" or "uncanonical:demo-api"
  // node instead of creating a new duplicate.
  let createdNodes = 0;
  const idRemap = new Map();
  for (const node of effective.nodes) {
    if (!endpointModelIds.has(node.id)) {
      warnings.push(`Ignoring non-endpoint node emitted by edge-ctx model: ${node.id}`);
      continue;
    }
    const resolvedId = resolveModelNodeId(node.id, existingNodeIds, nodeIdByModelId);
    idRemap.set(node.id, resolvedId);
    if (existingNodeIds.has(resolvedId)) continue;
    // Do not materialize nodes that are outside the skeleton-imported set:
    // they could never anchor to a canonical hindsight-* edge via any edge.
    if (!skeletonNodeIds.has(resolvedId)) {
      warnings.push(`Ignoring out-of-scope node emitted by edge-ctx model: ${node.id}`);
      continue;
    }
    const properties = {
      display_name: node.name,
      type: node.type,
      provenance: {
        source: 'contextual-graph',
        inferred: 'edge-context',
        model_refs: [modelRef],
        updated_at: timestamp,
      },
      updated_at: timestamp,
    };
    upsertNode(db, serverId, bankId, resolvedId, ['active'], properties);
    existingNodeIds.add(resolvedId);
    nodeIdByModelId.set(resolvedId, resolvedId);
    nodeIdByModelId.set(normalizeModelNodeId(resolvedId), resolvedId);
    createdNodes += 1;
  }

  // Merge the edge-context model_ref into existing nodes that the model
  // resolved to, so the provenance chain is complete even when the model only
  // emitted a bare name such as "demo-api" that matched an existing node.
  for (const [modelId, resolvedId] of idRemap.entries()) {
    if (modelId === resolvedId) continue;
    const existingResult = getNode(db, serverId, bankId, resolvedId);
    const existingNode = existingResult?.success ? existingResult.data : null;
    if (!existingNode) continue;
    const properties = { ...existingNode.properties };
    const provenance = { ...(properties.provenance || {}) };
    provenance.source = 'contextual-graph';
    provenance.inferred = 'edge-context';
    provenance.model_refs = mergeModelRefs(provenance.model_refs, modelRef);
    provenance.updated_at = timestamp;
    properties.provenance = provenance;
    properties.updated_at = timestamp;
    upsertNode(db, serverId, bankId, resolvedId, existingNode.labels, properties);
  }

  const appliedEdges = [];
  const touchedEdgeIds = new Set();
  let skippedOutOfScope = 0;

  for (const modelEdge of effective.edges) {
    if (!modelEdge.from || !modelEdge.to || !modelEdge.type) {
      warnings.push('Skipping malformed model edge missing from/to/type');
      continue;
    }

    const fromId = idRemap.get(modelEdge.from) || resolveModelNodeId(modelEdge.from, existingNodeIds, nodeIdByModelId);
    const toId = idRemap.get(modelEdge.to) || resolveModelNodeId(modelEdge.to, existingNodeIds, nodeIdByModelId);

    // Both endpoints must be skeleton-imported nodes; otherwise the edge
    // cannot be anchored to a canonical hindsight-* edge — skip and report.
    if (!skeletonNodeIds.has(fromId) || !skeletonNodeIds.has(toId)) {
      skippedOutOfScope += 1;
      warnings.push(`Skipping out-of-scope edge ${modelEdge.from}->${modelEdge.to}: endpoint not in skeleton-imported nodes`);
      continue;
    }

    // Compute the deterministic edge id first. Different labels/details produce
    // different ids, so parallel edges (e.g. "rated Jasper records" and
    // "rated charging" between the same endpoints) stay separate rows.
    let edgeId = buildDirectedEdgeId(fromId, toId, modelEdge.type, modelEdge.label, 'edge-ctx', modelEdge.detail);
    const getResult = getEdge(db, serverId, bankId, edgeId);
    const existing = getResult?.success ? getResult.data : null;

    if (existing && touchedEdgeIds.has(existing.cge_id)) {
      // Already handled another model edge with the same deterministic id in
      // this pass (should not happen with deterministic ids, but guard anyway).
      continue;
    }

    logger.debug('applyEdgeContext edge decision', {
      extId: model.mm_ext_id,
      modelEdge: { from: modelEdge.from, to: modelEdge.to, type: modelEdge.type, label: modelEdge.label, detail: modelEdge.detail?.slice(0, 60) },
      resolved: { fromId, toId },
      edgeId,
      existingId: existing?.cge_id || null,
    });

    let source;
    let target;
    let properties;

    const edgeProperties = modelEdge.properties || {};
    const baseProperties = {
      protocol: edgeProperties.protocol ?? '',
      format: edgeProperties.format ?? '',
      frequency: edgeProperties.frequency ?? '',
      auth: edgeProperties.auth ?? '',
      encryption: edgeProperties.encryption ?? '',
      directed: true,
      label: modelEdge.label ?? '',
      detail: modelEdge.detail ?? '',
      evidence: modelEdge.evidence ?? [],
    };

    if (existing) {
      source = fromId;
      target = toId;
      properties = {
        ...baseProperties,
        provenance: {
          ...(existing.cge_properties?.provenance || {}),
          source: 'contextual-graph',
          model_refs: mergeModelRefs(existing.cge_properties?.provenance?.model_refs, modelRef),
          updated_at: timestamp,
        },
        updated_at: timestamp,
      };
    } else {
      source = fromId;
      target = toId;
      properties = {
        ...baseProperties,
        provenance: {
          source: 'contextual-graph',
          model_refs: [modelRef],
          updated_at: timestamp,
        },
        updated_at: timestamp,
      };
    }

    upsertEdge(db, serverId, bankId, edgeId, source, target, modelEdge.type, properties);
    touchedEdgeIds.add(edgeId);
    appliedEdges.push(edgeId);
  }

  logger.debug('applyEdgeContext result', {
    extId: model.mm_ext_id,
    appliedEdges: appliedEdges.length,
    skippedOutOfScope,
    createdNodes,
    deletedNodes,
    warnings,
  });

  return { success: true, applied: { edgeIds: appliedEdges, createdNodes, deletedNodes, skippedOutOfScope, scopeMismatches }, warnings };
}

/**
 * Build a map from normalized model-emitted node ids to the actual existing
 * working-graph node id that best represents the same entity. This lets a bare
 * "demo-api" emitted by a model resolve to an existing "svc:demo-api" or
 * "uncanonical:demo-api" node, and lets a discovery alias like
 * "found:demo-api" resolve to the same existing node.
 *
 * @param {Array} allNodes
 * @returns {Map<string, string>}
 */
function buildNodeIdByModelIdMap(allNodes) {
  const map = new Map();
  for (const node of allNodes) {
    const id = node.cgn_id;

    // Register every lookup key for this existing node: normalized id,
    // discovery-prefixed aliases, display name, and aliases.
    for (const key of modelNodeLookupKeys(id).concat([id])) {
      if (!map.has(key)) {
        map.set(key, id);
      }
    }

    const display = node.cgn_properties?.display_name;
    if (display) {
      for (const key of modelNodeLookupKeys(display)) {
        if (!map.has(key)) {
          map.set(key, id);
        }
      }
    }

    for (const alias of node.cgn_properties?.aliases || []) {
      for (const key of modelNodeLookupKeys(alias)) {
        if (!map.has(key)) {
          map.set(key, id);
        }
      }
    }
  }
  return map;
}

/**
 * Resolve a node id emitted by a model to the canonical working-graph node id.
 * First try exact match, then all normalized lookup keys, then display
 * name/alias match.
 *
 * @param {string} modelId
 * @param {Set<string>|Map<string, *>} existingNodeIdsOrMap
 * @param {Map<string, string>} nodeIdByModelId
 * @returns {string}
 */
function resolveModelNodeId(modelId, existingNodeIdsOrMap, nodeIdByModelId) {
  const keys = [modelId, ...modelNodeLookupKeys(modelId)];
  for (const key of keys) {
    if (existingNodeIdsOrMap instanceof Map) {
      if (existingNodeIdsOrMap.has(key)) return key;
    } else if (existingNodeIdsOrMap.has(key)) {
      return key;
    }
  }
  for (const key of keys) {
    if (nodeIdByModelId.has(key)) {
      return nodeIdByModelId.get(key);
    }
  }
  return modelId;
}

function applyDiscoveryContext(db, serverId, bankId, model, output, timestamp) {
  const seedId = model.scope?.seed_id;
  if (!seedId) {
    return { success: false, error: 'Cannot resolve seed id from discover model scope', code: 'BAD_SCOPE' };
  }

  const seedNodeResult = getNode(db, serverId, bankId, seedId);
  if (!seedNodeResult?.success || !seedNodeResult.data) {
    return { success: false, error: `Seed node not found: ${seedId}`, code: 'NODE_NOT_FOUND' };
  }
  const seedNode = seedNodeResult.data;

  const modelRef = buildModelRef(model, output.raw, timestamp);

  // Attach/refresh the model ref on the seed node.
  const seedProperties = {
    ...seedNode.properties,
    provenance: {
      ...(seedNode.properties?.provenance || {}),
      source: 'contextual-graph',
      model_refs: mergeModelRefs(seedNode.properties?.provenance?.model_refs, modelRef),
      updated_at: timestamp,
    },
    updated_at: timestamp,
  };
  upsertNode(db, serverId, bankId, seedId, seedNode.labels || [], seedProperties);

  // Remove old discovered nodes/edges attached to this model ref.
  const allNodesResult = listNodes(db, serverId, bankId, { limit: 10000 });
  const allEdgesResult = listEdges(db, serverId, bankId, { limit: 10000 });
  const allNodes = allNodesResult?.success ? allNodesResult.data : [];
  const allEdges = allEdgesResult?.success ? allEdgesResult.data : [];

  for (const edge of allEdges) {
    const refs = edge.cge_properties?.provenance?.model_refs || [];
    if (refs.some((ref) => ref?.ext_id === model.mm_ext_id)) {
      deleteEdge(db, serverId, bankId, edge.cge_id);
    }
  }

  for (const node of allNodes) {
    if (node.cgn_id === seedId) continue;
    const refs = node.cgn_properties?.provenance?.model_refs || [];
    // Preserve nodes that are seeds for their own discovery model; they are not
    // disposable discovered nodes for this ref.
    const isOwnSeed = refs.some((ref) => {
      const roleScope = scopeMap.get(ref?.model_ext_id);
      return roleScope === 'seed' && ref?.scope?.seed_id === node.cgn_id;
    });
    if (isOwnSeed) continue;
    if (refs.some((ref) => ref?.ext_id === model.mm_ext_id)) {
      deleteNode(db, serverId, bankId, node.cgn_id);
    }
  }

  // Upsert new discovered nodes and edges.
  const allNodesMap = new Map(allNodes.map((n) => [n.cgn_id, n]));
  const nodeIdByModelId = buildNodeIdByModelIdMap(allNodes);
  const nodeIds = new Set([seedId]);
  const idRemap = new Map();
  let createdNodes = 0;
  let createdEdges = 0;

  for (const node of output.graph.nodes) {
    const strippedId = stripDiscoveryPrefix(node.id);
    const resolvedId = resolveModelNodeId(strippedId, allNodesMap, nodeIdByModelId);
    idRemap.set(strippedId, resolvedId);
    nodeIds.add(resolvedId);
    nodeIdByModelId.set(normalizeModelNodeId(resolvedId), resolvedId);
    const existingNodeResult = getNode(db, serverId, bankId, resolvedId);
    const existingNode = existingNodeResult?.success ? existingNodeResult.data : null;
    const existingProperties = existingNode?.properties || {};
    const existingLabels = existingNode?.labels || [];

    const isExistingNode = allNodesMap.has(resolvedId);
    const isGroundedOrCanonical = existingLabels.includes('grounded') || existingLabels.includes('canonical');

    const discoveredProperties = {
      ...existingProperties,
      // Only set name/type from the discovery output for new candidate nodes.
      // Canonical and grounded nodes keep their existing display_name/type.
      ...(!isExistingNode ? { display_name: node.name, type: node.type } : {}),
      provenance: {
        ...(existingProperties.provenance || {}),
        source: 'contextual-graph',
        discovery: 'discovered',
        model_refs: mergeModelRefs(existingProperties.provenance?.model_refs, modelRef),
        updated_at: timestamp,
      },
      updated_at: timestamp,
    };
    // Discovery owns a node unless it is already grounded/canonical. This covers
    // brand-new nodes and nodes that were previously created by edge-ctx/etc.
    const discoveredLabels = isGroundedOrCanonical
      ? [...new Set([...existingLabels, 'active'])]
      : [...new Set([...existingLabels, 'candidate', 'active'])];
    upsertNode(db, serverId, bankId, resolvedId, discoveredLabels, discoveredProperties);
    createdNodes += 1;
  }

  for (const edge of output.graph.edges) {
    const fromId = idRemap.get(stripDiscoveryPrefix(edge.from)) || resolveModelNodeId(stripDiscoveryPrefix(edge.from), allNodesMap, nodeIdByModelId);
    const toId = idRemap.get(stripDiscoveryPrefix(edge.to)) || resolveModelNodeId(stripDiscoveryPrefix(edge.to), allNodesMap, nodeIdByModelId);

    if (!nodeIds.has(fromId) || !nodeIds.has(toId)) {
      warnings.push(`Discovery edge ${edge.from} -> ${edge.to} references a node not emitted by the model; skipping`);
      continue;
    }

    // A discovered relationship between two grounded/canonical nodes is itself
    // grounded; only edges that touch at least one candidate remain candidates.
    const fromNode = allNodesMap.get(fromId);
    const toNode = allNodesMap.get(toId);
    const fromGroundedOrCanonical = fromNode?.cgn_labels?.includes('grounded') || fromNode?.cgn_labels?.includes('canonical');
    const toGroundedOrCanonical = toNode?.cgn_labels?.includes('grounded') || toNode?.cgn_labels?.includes('canonical');
    const edgeLabels = fromGroundedOrCanonical && toGroundedOrCanonical ? ['grounded'] : ['candidate'];

    const edgeId = `discovered-${seedId}-${fromId}-${toId}-${edge.type}`;
    const existingEdgeResult = getEdge(db, serverId, bankId, edgeId);
    const existingEdge = existingEdgeResult?.success ? existingEdgeResult.data : null;
    const existingProperties = existingEdge?.cge_properties || {};
    const edgeProperties = {
      ...existingProperties,
      labels: edgeLabels,
      label: edge.label,
      detail: edge.detail,
      evidence: edge.evidence,
      provenance: {
        ...(existingProperties.provenance || {}),
        source: 'contextual-graph',
        discovery: 'discovered',
        model_refs: mergeModelRefs(existingProperties.provenance?.model_refs, modelRef),
        updated_at: timestamp,
      },
      updated_at: timestamp,
    };
    upsertEdge(db, serverId, bankId, edgeId, fromId, toId, edge.type, edgeProperties);
    createdEdges += 1;
  }

  return { success: true, applied: { seedId, nodeCount: createdNodes, edgeCount: createdEdges } };
}
