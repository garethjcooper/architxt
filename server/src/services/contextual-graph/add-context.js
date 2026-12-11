import { createLogger } from '../../utils/logger.js';
import { importHindsightSkeleton } from './import-hindsight-skeleton.js';
import { listNodes, listEdges, upsertNode, upsertEdge, getNode } from '../../db/crud/contextual-graph.js';
import { listMentalModels, getMentalModelRowByExtId } from '../../db/crud/mental-models.js';
import {
  deriveContextualModelSpec,
  SCOPE_VALUES,
} from './template-models.js';
import { deployMentalModelBatch } from './deploy-models.js';

const logger = createLogger('contextual-graph-add-context');

/** Resolve a template's attached node-entity ids to canonical entity_id strings. */
function entityIdsForNodeAttachment(db, mmId) {
  const rows = db.prepare(`
    SELECT e.ent_entity_id FROM mental_model_entities mme
    JOIN entities e ON mme.ent_id = e.ent_id
    WHERE mme.mm_id = ?
  `).all(mmId);
  return new Set(rows.map((r) => r.ent_entity_id));
}

/**
 * Graph node ids are `type:bare-id` while entities.ent_entity_id is the bare
 * id, so match a node against an attachment set in both forms (case-insensitive).
 */
function nodeMatchesAttachments(nodeId, allowedEntityIds) {
  if (allowedEntityIds.has(nodeId)) return true;
  const lower = String(nodeId).toLowerCase();
  if (lower.includes(':')) {
    const bare = lower.slice(lower.indexOf(':') + 1);
    for (const allowed of allowedEntityIds) {
      if (String(allowed).toLowerCase() === bare) return true;
    }
  }
  return false;
}

/** Resolve a template's attached (from,to) pairs to canonical sorted entity_id pair keys. */
function pairEntityIdsForEdgeAttachment(db, mmId) {
  const rows = db.prepare(`
    SELECT fe.ent_entity_id AS src, te.ent_entity_id AS dst
    FROM mental_model_edge_entities mee
    JOIN entities fe ON mee.from_ent_id = fe.ent_id
    JOIN entities te ON mee.to_ent_id = te.ent_id
    WHERE mee.mm_id = ?
  `).all(mmId);
  if (rows.length === 0) return null;
  return new Set(rows.map((r) => sortPair(r.src, r.dst)));
}

/** Legacy model-type slug → system template ext_id (pre-ext_id configs). */
const LEGACY_SLUG_TO_EXT_ID = new Map(
  Object.entries({
    'entity-summary': 'entity-summary-{entity-id}',
    'entity-capabilities': 'entity-capabilities-{entity-id}',
    'edge-ctx': 'edge-ctx-{source-id}|{target-id}',
  }),
);

/**
 * Resolve the deployable template mental models for this run.
 * allowedModelIds is a list of mental-model ext_ids (new) or legacy
 * model-type slugs (old configs); undefined/null means "all templates".
 */
function resolveAllowedTemplates(db, allowedModelIds) {
  const listResult = listMentalModels(db, { limit: 10000 });
  const all = Array.isArray(listResult) ? listResult : (listResult?.data || []);
  const templates = all.filter(
    (m) => m.mm_is_template === 'true' || m.mm_is_template === true,
  );
  if (!Array.isArray(allowedModelIds)) {
    return templates.filter((m) => m.mm_derivation_scope === 'node' || m.mm_derivation_scope === 'edge');
  }
  const allowed = new Set(allowedModelIds);
  const isAllowedTemplate = (m) => {
    if (allowed.has(m.mm_ext_id)) return true;
    // Legacy slug/role entries match their system template.
    for (const [slug, extId] of LEGACY_SLUG_TO_EXT_ID) {
      if (allowed.has(slug) && m.mm_ext_id === extId) return true;
    }
    // Legacy role ids map to their system template ext_id.
    const LEGACY_ROLE_TO_EXT_ID = {
      sys_entity_summary: 'entity-summary-{entity-id}',
      sys_entity_capabilities: 'entity-capabilities-{entity-id}',
      sys_edge_context: 'edge-ctx-{source-id}|{target-id}',
    };
    for (const [role, extId] of Object.entries(LEGACY_ROLE_TO_EXT_ID)) {
      if (allowed.has(role) && m.mm_ext_id === extId) return true;
    }
    return false;
  };
  return templates.filter((m) => {
    if (m.mm_derivation_scope !== 'node' && m.mm_derivation_scope !== 'edge') return false;
    return isAllowedTemplate(m);
  });
}

/**
 * Add context to the working graph for a given Hindsight bank.
 *
 * User-led job that:
 * 1. Imports the current Hindsight entity graph skeleton.
 * 2. Derives and deploys mental models for active graph elements based on the
 *    bank's `allowed_models` (mental-model ext_ids).
 *
 * Derived models are rendered from template models and pushed
 * directly to Hindsight; no per-instance mental_models rows are created.
 *
 * Existing working-graph nodes that are absent from the import are never deleted.
 *
 * @param {Object} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {Object} [options]
 * @param {number} [options.min_count] - passed to Hindsight /entities/graph
 * @param {number} [options.min_weight] - minimum edge weight to import
 * @param {string[]} [options.node_ids] - explicit subset of working-graph nodes to contextualize
 * @param {boolean} [options.import_skeleton] - whether to re-import the Hindsight skeleton first
 * @param {string[]} [options.seed_node_ids] - manual seed nodes to discover around
 * @param {Object} [options.neighborhood] - discovery scope
 * @param {number} [options.neighborhood.top_k_neighbors]
 * @param {string[]} [options.allowed_models] - mental-model ext_ids to deploy; defaults to all node/edge-scoped templates
 * @param {number} [options.max_models_per_run] - cap total models deployed in one run
 * @param {string[]} [options.exclude_node_ids] - never deploy models for these nodes
 * @param {string[]} [options.include_node_ids] - if provided, only deploy models for these nodes
 * @returns {Promise<{success: boolean, queued?: {entitySummary: number, entityCapabilities: number, edge: number, discover: number, total: number}, composed?: string[], failed?: {ext_id: string, error: string, code?: string}[], unchanged?: string[], pushed?: string[], skipped_by_restriction?: number, error?: string, code?: string}>}
 */
export async function addContext(
  db,
  serverId,
  bankId,
  options = {},
) {
  if (!serverId || !bankId) {
    return { success: false, error: 'server_id and bank_id are required', code: 'MISSING_PARAMS' };
  }

  const importSkeleton = options.import_skeleton !== false;
  // neighborhood was only used by discovery seeding, which has been removed;
  // keep accepting the option for API compatibility.
  void options.neighborhood;

  // Resolve allowed templates by ext_id (with legacy slug/role compat).
  // An empty array means "no models allowed"; undefined/null means "all".
  const allowedTemplates = resolveAllowedTemplates(db, options.allowed_models ?? options.allowed_model_types);
  const allowedByScope = {
    node: allowedTemplates.filter((m) => m.mm_derivation_scope === 'node'),
    edge: allowedTemplates.filter((m) => m.mm_derivation_scope === 'edge'),
  };

  const maxModelsPerRun = typeof options.max_models_per_run === 'number' && options.max_models_per_run > 0
    ? options.max_models_per_run
    : Infinity;
  const excludeNodeIds = new Set(Array.isArray(options.exclude_node_ids) ? options.exclude_node_ids : []);
  const includeNodeIds = Array.isArray(options.include_node_ids) && options.include_node_ids.length > 0
    ? new Set(options.include_node_ids)
    : null;
  const restrictNode = (id) => !excludeNodeIds.has(id) && (!includeNodeIds || includeNodeIds.has(id));

  // Step 1: optionally import current Hindsight skeleton.
  let importResult = { success: true, imported: { nodes: 0, edges: 0 } };
  if (importSkeleton) {
    importResult = await importHindsightSkeleton(
      db,
      serverId,
      bankId,
      {
        min_count: options.min_count,
        min_weight: options.min_weight,
        top_k_nodes: options.top_k_nodes,
        include_patterns: options.include_patterns,
        exclude_patterns: options.exclude_patterns,
      },
      options.fetchGraph,
    );
    if (!importResult.success) {
      return importResult;
    }
  }

  // Step 2: load existing working graph.
  const [existingNodesResult, existingEdgesResult] = await Promise.all([
    listNodes(db, serverId, bankId, { limit: 10000 }),
    listEdges(db, serverId, bankId, { limit: 10000 }),
  ]);

  const existingNodes = existingNodesResult.data || [];
  const existingEdges = existingEdgesResult.data || [];

  const existingNodeIds = new Set(existingNodes.map((n) => n.cgn_id));

  // Subset filter. If node_ids is provided, only operate on those nodes and
  // edges whose both endpoints are in the subset.
  const subsetNodeIds = Array.isArray(options.node_ids)
    ? new Set(options.node_ids.filter((id) => existingNodeIds.has(id)))
    : null;
  const inSubset = (id) => {
    if (!restrictNode(id)) return false;
    return subsetNodeIds ? subsetNodeIds.has(id) : true;
  };
  const filteredNodes = subsetNodeIds
    ? existingNodes.filter((n) => subsetNodeIds.has(n.cgn_id) && restrictNode(n.cgn_id))
    : existingNodes.filter((n) => restrictNode(n.cgn_id));
  const filteredEdges = subsetNodeIds
    ? existingEdges.filter((e) => subsetNodeIds.has(e.cge_source_id) && subsetNodeIds.has(e.cge_target_id))
    : existingEdges;

  // Step 3: derive node-scoped models for active, grounded/canonical nodes
  // without an existing ref for each allowed node-scoped template.
  // Attachment rows (mental_model_entities) on a node-scope template filter
  // expansion to those entities; no rows means expand to all nodes.
  const nodeTemplates = allowedByScope.node;
  // Resolve each node-scope template's attachment rows to the set of canonical
  // entity_id strings it is limited to (null = expand to all nodes).
  const nodeAttachmentByMmId = new Map();
  for (const t of nodeTemplates) {
    const entityIds = entityIdsForNodeAttachment(db, t.mm_id);
    nodeAttachmentByMmId.set(t.mm_id, entityIds.size > 0 ? entityIds : null);
  }
  const specsByExtId = new Map();
  for (const t of nodeTemplates) {
    specsByExtId.set(t.mm_ext_id, []);
  }

  for (const node of filteredNodes) {
    if (!node.cgn_labels?.includes('active')) continue;
    if (!inSubset(node.cgn_id)) continue;
    // Candidate nodes and plain active edge-ctx endpoints must be promoted first.
    if (!node.cgn_labels?.includes('grounded') && !node.cgn_labels?.includes('canonical')) continue;

    const target = {
      id: node.cgn_id,
      displayName: node.cgn_properties?.display_name || node.cgn_id,
    };

    for (const t of nodeTemplates) {
      const allowed = nodeAttachmentByMmId.get(t.mm_id);
      // Graph node ids are `type:bare-id`; the attachment set holds bare
      // entity_id strings — nodeMatchesAttachments tolerates both forms.
      if (allowed && !nodeMatchesAttachments(node.cgn_id, allowed)) continue;
      if (hasModelRef(node.cgn_properties, t.mm_ext_id)) continue;
      const values = SCOPE_VALUES.node(target);
      const spec = await deriveContextualModelSpec(db, t, 'node', values);
      specsByExtId.get(t.mm_ext_id).push(spec);
    }
  }

  // Step 4: derive edge-scoped models for active undirected edge pairs
  // without an existing ref for each allowed edge-scoped template.
  // Attachment rows (mental_model_edge_entities) on an edge-scope template
  // filter expansion to those exact (from, to) pairs; no rows = all edges.
  const edgeTemplates = allowedByScope.edge;
  const edgeAttachmentByMmId = new Map();
  for (const t of edgeTemplates) {
    edgeAttachmentByMmId.set(t.mm_id, pairEntityIdsForEdgeAttachment(db, t.mm_id));
  }

  for (const t of edgeTemplates) {
    if (!specsByExtId.has(t.mm_ext_id)) specsByExtId.set(t.mm_ext_id, []);
  }

  const seenEdgePairs = new Set();
  for (const edge of filteredEdges) {
    // Only run on undirected skeleton edges.
    if (edge.cge_type !== null && edge.cge_properties?.directed !== false) continue;
    if (edge.cge_properties?.labels?.includes('candidate')) continue;

    // Endpoints must be grounded/canonical and active.
    const sourceNode = existingNodes.find((n) => n.cgn_id === edge.cge_source_id);
    const targetNode = existingNodes.find((n) => n.cgn_id === edge.cge_target_id);
    const sourceActive = sourceNode?.cgn_labels?.includes('active');
    const targetActive = targetNode?.cgn_labels?.includes('active');
    const sourceGroundedOrCanonical = sourceNode?.cgn_labels?.includes('grounded') || sourceNode?.cgn_labels?.includes('canonical');
    const targetGroundedOrCanonical = targetNode?.cgn_labels?.includes('grounded') || targetNode?.cgn_labels?.includes('canonical');

    if (!sourceActive || !targetActive) continue;
    if (!sourceGroundedOrCanonical || !targetGroundedOrCanonical) continue;
    if (!inSubset(edge.cge_source_id) || !inSubset(edge.cge_target_id)) continue;

    const pk = sortPair(edge.cge_source_id, edge.cge_target_id);
    if (seenEdgePairs.has(pk)) continue;
    seenEdgePairs.add(pk);

    for (const t of edgeTemplates) {
      const allowed = edgeAttachmentByMmId.get(t.mm_id);
      if (allowed) {
        const pkCanonical = sortPair(edge.cge_source_id, edge.cge_target_id);
        if (!allowed.has(pkCanonical)) continue;
      }
      if (hasModelRef(edge.cge_properties, t.mm_ext_id)) continue;
      const sourceTarget = {
        id: sourceNode.cgn_id,
        displayName: sourceNode.cgn_properties?.display_name || sourceNode.cgn_id,
      };
      const targetTarget = {
        id: targetNode.cgn_id,
        displayName: targetNode.cgn_properties?.display_name || targetNode.cgn_id,
      };
      const values = SCOPE_VALUES.edge(sourceTarget, targetTarget);
      const spec = await deriveContextualModelSpec(db, t, 'edge', values);
      specsByExtId.get(t.mm_ext_id).push(spec);
    }
  }

  // Step 5: discovery/seed models are no longer seeded or derived — the
  // `discover-{seed-id}` template was removed from the seed data, so any
  // remaining discover specs would have no template row to render from.

  // Step 6: dedupe, cap, deploy, and record provenance.
  const dedupedSpecsByExtId = new Map();
  for (const [key, specs] of specsByExtId) {
    dedupedSpecsByExtId.set(key, dedupeSpecsByExtId(specs));
  }
  // Discover specs are no longer derived (the seed template was removed);
  // keep the count at zero for the result shape.
  const discoverSpecs = [];

  const nodeSpecCount = [...dedupedSpecsByExtId.entries()]
    .filter(([key]) => allowedByScope.node.some((t) => t.mm_ext_id === key))
    .reduce((sum, [, specs]) => sum + specs.length, 0);
  const edgeSpecCount = [...dedupedSpecsByExtId.entries()]
    .filter(([key]) => allowedByScope.edge.some((t) => t.mm_ext_id === key))
    .reduce((sum, [, specs]) => sum + specs.length, 0);

  const extIdOrder = allowedTemplates.map((t) => t.mm_ext_id);
  const allUnrestrictedSpecs = [...dedupedSpecsByExtId.entries()]
    .sort(([a], [b]) => extIdOrder.indexOf(a) - extIdOrder.indexOf(b))
    .flatMap(([, specs]) => specs);

  const skippedByRestriction = Math.max(0, allUnrestrictedSpecs.length - maxModelsPerRun);
  const allSpecs = allUnrestrictedSpecs.slice(0, maxModelsPerRun);

  const deployFn = options.deployBatch || deployMentalModelBatch;
  const deployResult = await deployFn(db, serverId, bankId, allSpecs);

  if (deployResult.failed.length > 0) {
    logger.warn('Some contextual models failed to deploy', {
      serverId,
      bankId,
      failedCount: deployResult.failed.length,
    });
  }

  const now = new Date().toISOString();
  for (const spec of allSpecs) {
    if (!deployResult.composed.includes(spec.ext_id)) continue;
    await recordModelProvenance(db, serverId, bankId, spec, now);
  }

  return {
    success: true,
    queued: {
      node: nodeSpecCount,
      edge: edgeSpecCount,
      discover: discoverSpecs.length,
      total: allUnrestrictedSpecs.length,
    },
    composed: deployResult.composed,
    pushed: deployResult.pushed || [],
    unchanged: deployResult.unchanged || [],
    failed: deployResult.failed,
    skipped_by_restriction: skippedByRestriction,
  };
}

async function recordModelProvenance(db, serverId, bankId, spec, now) {
  const scope = spec.scope;
  const scopeType = spec.scopeType
    || (spec.model_ext_id ? (getMentalModelRowByExtId(db, spec.model_ext_id)?.mm_derivation_scope || null) : null)
    || (spec.scope?.seed_id ? 'seed' : null);

  if (scopeType === 'node') {
    const nodeId = scope?.node_id;
    if (!nodeId) return;
    const node = getNode(db, serverId, bankId, nodeId)?.data;
    if (!node) return;

    const properties = mergeProperties(node.cgn_properties, spec, now);
    upsertNode(db, serverId, bankId, nodeId, node.cgn_labels, properties);
    return;
  }

  if (scopeType === 'edge') {
    const sourceId = scope?.source_id;
    const targetId = scope?.target_id;
    if (!sourceId || !targetId) return;

    // Attach the edge-ctx ref to the undirected, grounded skeleton edge. Edge-ctx
    // models may later produce directed typed edges; the model ref must live on
    // the original undirected edge so the derivation loop can find it consistently.
    const edge = listEdges(db, serverId, bankId, { limit: 10000 })?.data?.find((e) => {
      const matchesEndpoints =
        (e.cge_source_id === sourceId && e.cge_target_id === targetId) ||
        (e.cge_source_id === targetId && e.cge_target_id === sourceId);
      return matchesEndpoints && e.cge_type === null && e.cge_properties?.directed === false;
    });
    if (!edge) return;

    const properties = mergeProperties(edge.cge_properties, spec, now);
    upsertEdge(db, serverId, bankId, edge.cge_id, edge.cge_source_id, edge.cge_target_id, edge.cge_type, properties);
    return;
  }

  if (scopeType === 'seed') {
    const seedId = scope?.seed_id;
    if (!seedId) return;

    // Attach to the seed node that triggered discovery.
    const seedNode = getNode(db, serverId, bankId, seedId)?.data;
    if (seedNode) {
      const properties = mergeProperties(seedNode.cgn_properties, spec, now);
      upsertNode(db, serverId, bankId, seedId, seedNode.cgn_labels, properties);
    }

    return;
  }
}

function hasModelRef(properties, extId) {
  const refs = properties?.provenance?.model_refs;
  if (Array.isArray(refs)) {
    return refs.some((ref) => ref?.ext_id === extId || (ref?.model_ext_id === extId));
  }
  return false;
}

function mergeProperties(current, spec, now) {
  const existingRefs = current?.provenance?.model_refs || [];
  const dedupedRefs = existingRefs.filter((ref) => ref?.ext_id !== spec.ext_id);
  const modelRefs = [...dedupedRefs, { model_ext_id: spec.model_ext_id || null, ext_id: spec.ext_id, scope: spec.scope, attached_at: now }];
  return {
    ...current,
    provenance: {
      ...(current?.provenance || {}),
      model_refs: modelRefs,
      source: 'contextual-graph',
      updated_at: now,
    },
    updated_at: now,
  };
}

function dedupeSpecsByExtId(specs) {
  const seen = new Set();
  return specs.filter((spec) => {
    if (!spec?.ext_id || seen.has(spec.ext_id)) return false;
    seen.add(spec.ext_id);
    return true;
  });
}

function normPairMember(id) {
  const lower = String(id).toLowerCase();
  return lower.includes(':') ? lower.slice(lower.indexOf(':') + 1) : lower;
}

function sortPair(a, b) {
  const na = normPairMember(a);
  const nb = normPairMember(b);
  return na <= nb ? `${na}|${nb}` : `${nb}|${na}`;
}
