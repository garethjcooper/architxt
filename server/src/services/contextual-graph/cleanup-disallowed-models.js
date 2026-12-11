import { createLogger } from '../../utils/logger.js';
import { extractModelRefsFromDb, stripModelRefsFromProperties } from './graph-model-refs.js';
import { deleteMentalModel, listAllMentalModels } from '../hindsight/mental-models.js';
import { getMentalModelRowByExtId } from '../../db/crud/mental-models.js';
import {
  deleteNode,
  deleteEdge,
  listNodes,
  listEdges,
  upsertNode,
  upsertEdge,
} from '../../db/crud/contextual-graph.js';
import { templateExtIdMatches } from './template-models.js';

const logger = createLogger('contextual-graph-cleanup');

/**
 * Delete generated contextual-graph mental models whose ext_id is not in the
 * bank's allowed_models list, remove any applied mental-model data they
 * produced (generated edges, discovered subgraphs), and strip their refs
 * from the local graph.
 *
 * This is the reconcile half of a sync run: anything not allowed is removed
 * from both Hindsight and the local working graph so it is no longer refreshed
 * or surfaced in the UI.
 *
 * @param {Object} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {string[]} allowedModelExtIds - mental-model template ext_ids allowed for this bank
 * @param {Object} [options]
 * @param {Function} [options.deleteFromHindsight] - override for testing
 * @param {Function} [options.listMentalModels] - override for testing
 */
export async function cleanupDisallowedModels(
  db,
  serverId,
  bankId,
  allowedModelExtIds,
  options = {},
) {
  if (!serverId || !bankId) {
    return { success: false, error: 'server_id and bank_id are required', code: 'MISSING_PARAMS' };
  }

  const allowed = new Set(Array.isArray(allowedModelExtIds) ? allowedModelExtIds : []);
  // Allowed entries are template ext_ids (e.g. "entity-summary-{entity-id}");
  // derived instance ids share the literal prefix before the first placeholder.
  // Legacy slug/role entries in old configs map to their system template ext_id.
  const LEGACY_SLUG_TO_EXT_ID = {
    'entity-summary': 'entity-summary-{entity-id}',
    'entity-capabilities': 'entity-capabilities-{entity-id}',
    'edge-ctx': 'edge-ctx-{source-id}|{target-id}',
  };
  const LEGACY_ROLE_TO_EXT_ID = {
    sys_entity_summary: 'entity-summary-{entity-id}',
    sys_entity_capabilities: 'entity-capabilities-{entity-id}',
    sys_edge_context: 'edge-ctx-{source-id}|{target-id}',
  };
  for (const raw of [...allowed]) {
    const legacy = LEGACY_SLUG_TO_EXT_ID[raw] || LEGACY_ROLE_TO_EXT_ID[raw];
    if (legacy) allowed.add(legacy);
  }
  const allowedList = [...allowed];
  // Allowed entries are template ext_ids (e.g. "entity-summary-{entity-id}" or
  // "{entity-id}-Billing-Issues"); derived instance ids match when every
  // placeholder in the template is replaced by a value.
  const isAllowedExtId = (extId) =>
    allowed.has(extId) || allowedList.some((t) => templateExtIdMatches(t, extId));

  // Use Hindsight as the source of truth for remote models so orphaned models
  // (whose local refs were already stripped) are also deleted.
  const listModels = options.listMentalModels || listAllMentalModels;
  const listResult = await listModels(serverId, bankId, { detail: 'metadata' });
  if (!listResult.success) {
    return { success: false, error: listResult.error, code: 'LIST_MODELS_FAILED' };
  }

  const remoteModels = listResult.mentalModels || [];
  const isContextualExtId = (extId) => {
    const row = getMentalModelRowByExtId(db, extId);
    const scope = row?.mm_derivation_scope;
    if (scope === 'node' || scope === 'edge') return true;
    // Legacy derived prefixes for models whose template row may be gone.
    return extId.startsWith('edge-ctx-') || extId.startsWith('entity-summary-') || extId.startsWith('entity-capabilities-');
  };
  const disallowedRemoteModels = remoteModels.filter((model) =>
    isContextualExtId(model.id) && !isAllowedExtId(model.id),
  );

  const refs = await extractModelRefsFromDb(db, serverId, bankId, {
    filterFn: ({ ext_id: extId }) => !isAllowedExtId(extId),
  });

  const removeSet = new Set([
    ...disallowedRemoteModels.map((model) => model.id),
    ...refs.extIds,
  ]);

  logger.info('Cleaning up disallowed contextual models', {
    serverId,
    bankId,
    allowedCount: allowed.size,
    remoteCount: disallowedRemoteModels.length,
    localRefCount: refs.extIds.length,
    total: removeSet.size,
  });

  const deleteFn = options.deleteFromHindsight || deleteMentalModel;

  const deleted = [];
  const failed = [];
  for (const extId of removeSet) {
    const result = await deleteFn(serverId, bankId, extId);
    if (result.success) {
      deleted.push(extId);
    } else {
      failed.push({ ext_id: extId, error: result.error });
    }
  }

  // Always clear local applied data and provenance for ids we attempted to
  // delete, even if the remote call failed. The remote model is either gone or
  // the user can retry; leaving stale generated data in the graph is the
  // symptom we are fixing.
  const cleared = await clearLocalModelData(db, serverId, bankId, removeSet, refs);

  return {
    success: true,
    deleted,
    failed,
    cleared,
  };
}

export async function clearLocalModelData(db, serverId, bankId, removeSet, refs) {
  const isDiscoveryExtId = (extId) => {
    // Discovery/seed models are no longer seeded; only treat legacy
    // `discover-` prefixed ext_ids as discovery artifacts.
    return typeof extId === 'string' && extId.startsWith('discover-');
  };

  const [nodesResult, edgesResult] = await Promise.all([
    listNodes(db, serverId, bankId, { limit: 10000 }),
    listEdges(db, serverId, bankId, { limit: 10000 }),
  ]);

  const nodes = nodesResult.data || [];
  const edges = edgesResult.data || [];

  let nodesCleared = 0;
  let edgesCleared = 0;

  const deletedNodeIds = new Set();
  const deletedEdgeIds = new Set();

  // 1. Discovery cleanup first, using the original snapshot so ref-stripping
  //    later does not hide the nodes/edges we need to remove.
  const discoveryIds = new Set([...removeSet].filter(isDiscoveryExtId));

  if (discoveryIds.size > 0) {
    for (const edge of edges) {
      const disallowedRefsOnEdge = refs.byEdgeId.get(edge.cge_id) || [];
      if (disallowedRefsOnEdge.some((extId) => discoveryIds.has(extId))) {
        deleteEdge(db, serverId, bankId, edge.cge_id);
        edgesCleared += 1;
        deletedEdgeIds.add(edge.cge_id);
      }
    }

    for (const node of nodes) {
      const disallowedRefsOnNode = refs.byNodeId.get(node.cgn_id) || [];
      if (!disallowedRefsOnNode.some((extId) => discoveryIds.has(extId))) continue;

      // Preserve nodes that are seeds for their own discovery model.
      const isOwnSeed = refs.byNodeId.get(node.cgn_id)?.some((extId) => {
        const ref = refs.byExtId?.get(extId);
        return isDiscoveryExtId(extId) && ref?.scope?.seed_id === node.cgn_id;
      });
      if (isOwnSeed) continue;

      deleteNode(db, serverId, bankId, node.cgn_id);
      nodesCleared += 1;
      deletedNodeIds.add(node.cgn_id);
    }
  }

  // 2. Strip refs and clear applied role data for remaining nodes/edges.
  for (const node of nodes) {
    if (deletedNodeIds.has(node.cgn_id)) continue;

    const properties = node.cgn_properties || node.properties || {};
    const nextProperties = stripModelRefsFromProperties(properties, removeSet);
    const effectiveProperties = nextProperties || { ...properties };

    let changed = nextProperties !== null;

    const disallowedRefsOnNode = refs.byNodeId.get(node.cgn_id) || [];
    changed = clearNodeRoleData(effectiveProperties) || changed;
    changed = clearSeedRoleData(effectiveProperties, node.cgn_id, disallowedRefsOnNode, isDiscoveryExtId) || changed;

    if (changed) {
      cleanupEmptyProvenance(effectiveProperties);
      upsertNode(db, serverId, bankId, node.cgn_id, node.cgn_labels, effectiveProperties);
      nodesCleared += 1;
    }
  }

  for (const edge of edges) {
    if (deletedEdgeIds.has(edge.cge_id)) continue;

    const properties = edge.cge_properties || edge.properties || {};
    const disallowedRefsOnEdge = refs.byEdgeId.get(edge.cge_id) || [];
    const edgeCtxRefsOnEdge = disallowedRefsOnEdge.filter((extId) => {
      const ref = refs.byExtId?.get(extId);
      const scope = ref?.scopeType || ref?.scope || getMentalModelRowByExtId(db, extId)?.mm_derivation_scope;
      return scope === 'edge' || (typeof extId === 'string' && extId.startsWith('edge-ctx-'));
    });

    const nextProperties = stripModelRefsFromProperties(properties, removeSet);
    const effectiveProperties = nextProperties || { ...properties };
    const remainingModelRefs = (effectiveProperties.provenance?.model_refs || []).filter(
      (ref) => ref && ref.ext_id && !removeSet.has(ref.ext_id),
    );

    let changed = nextProperties !== null;

    // Delete directed edge-ctx edges that were generated by a removed model and
    // have no remaining contextual model refs. We only delete if this specific
    // edge carried a removed edge-ctx ref.
    if (
      edgeCtxRefsOnEdge.length > 0 &&
      properties.directed === true &&
      (properties.label !== undefined || properties.detail !== undefined || properties.evidence !== undefined) &&
      remainingModelRefs.length === 0
    ) {
      deleteEdge(db, serverId, bankId, edge.cge_id);
      edgesCleared += 1;
      continue;
    }

    if (changed) {
      cleanupEmptyProvenance(effectiveProperties);
      upsertEdge(
        db,
        serverId,
        bankId,
        edge.cge_id,
        edge.cge_source_id,
        edge.cge_target_id,
        edge.cge_type,
        effectiveProperties,
      );
      edgesCleared += 1;
    }
  }

  return { nodes: nodesCleared, edges: edgesCleared };
}

function clearNodeRoleData(properties) {
  let changed = false;

  // Legacy node-scoped roles used to produce summary and capabilities fields.
  // Those fields are no longer persisted, but existing banks may still contain
  // them. Remove them whenever a node is touched during cleanup.
  const LEGACY_FIELDS = ['summary', 'capabilities'];
  for (const field of LEGACY_FIELDS) {
    if (properties[field] !== undefined) {
      delete properties[field];
      changed = true;
    }
  }

  return changed;
}

function clearSeedRoleData(properties, nodeId, disallowedRefsOnNode, isDiscoveryExtId) {
  let changed = false;

  // Clear discovery-only display_name overrides for discovered nodes.
  const hasDiscoveryRef = disallowedRefsOnNode.some((extId) => isDiscoveryExtId(extId));
  if (hasDiscoveryRef) {
    if (properties.display_name !== undefined && nodeId.startsWith('discovered-')) {
      delete properties.display_name;
      changed = true;
    }
  }

  return changed;
}

function cleanupEmptyProvenance(properties) {
  const provenance = properties.provenance;
  if (!provenance || typeof provenance !== 'object') return;
  if (Array.isArray(provenance.model_refs) && provenance.model_refs.length === 0) {
    delete provenance.model_refs;
  }
  if (Object.keys(provenance).length === 0) {
    delete properties.provenance;
  }
}
