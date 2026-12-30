// Shared helpers for MCP tool modules (moved out of server.js).
import { db } from '../db/connection.js';
import { listNodes, listEdges } from '../db/crud/contextual-graph.js';
import { CONTEXTUAL_GRAPH_TEMPLATES } from '../db/ensure-schema.js';
import { createPendingOperation, settlePendingOperation } from '../db/crud/pending-operations.js';
import { randomUUID } from 'crypto';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('mcp');

export const unwrap = (result) => result?.data ?? result?.banks ?? result ?? [];

export const errorResult = (message) => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
});

/**
 * Fire-and-track helper for long-running LLM calls (ask).
 *
 * Inserts a pending_operations row (action `mcp:<tool>`), starts the work
 * WITHOUT awaiting it, and returns a handle immediately. When the work
 * settles, the row is updated to completed (with pop_result) or failed.
 * The caller polls with the get_operation tool.
 *
 * @param {string} tool - tool name, e.g. 'ask'
 * @param {number} serverId
 * @param {string} bankId
 * @param {Promise<{success: boolean, data?: any, error?: string}>} work
 * @returns {{operation_id: string, pop_id: number}}
 */
export function startTrackedOperation(tool, serverId, bankId, work) {
  const operationId = `mcp-${tool}-${randomUUID()}`;
  const created = createPendingOperation(db, {
    pop_operation_id: operationId,
    pop_server_id: serverId,
    pop_bank_id: bankId,
    pop_action: `mcp:${tool}`,
    pop_status: 'running',
  });
  if (!created.success) throw new Error(created.error || 'failed to create operation');
  const popId = created.data;
  work.then((result) => {
    if (result?.success) {
      const settled = settlePendingOperation(db, popId, 'completed', { result: { data: result.data ?? null } });
      logger.info('MCP operation settled', {
        popId, operationId, tool, status: 'completed',
        resultBytes: result.data != null ? JSON.stringify(result.data).length : 0,
        settleOk: settled.success,
      });
    } else {
      settlePendingOperation(db, popId, 'failed', { errorMsg: result?.error || 'operation failed' });
      logger.info('MCP operation settled', { popId, operationId, tool, status: 'failed', error: result?.error });
    }
  }).catch((err) => {
    logger.error('Tracked MCP operation crashed', { popId, operationId, error: err.message });
    settlePendingOperation(db, popId, 'failed', { errorMsg: err.message });
  });
  return { operation_id: operationId, pop_id: popId };
}

/**
 * Resolve a caller-supplied entity reference (id or name/alias fragment)
 * to the set of matching local graph node ids. Shared by get_entity_graph
 * and find_paths so matching semantics stay identical.
 */
export function resolveLocalEntities(db, serverId, bankId, ref) {
  const q = String(ref ?? '').trim().toLowerCase();
  if (!q) return [];
  const allNodes = listNodes(db, serverId, bankId, { limit: 5000 });
  const nodeRows = Array.isArray(allNodes?.data ?? allNodes) ? (allNodes.data ?? allNodes) : [];
  const labelOf = (n) => {
    const labels = n?.cgn_labels ?? n?.labels ?? [];
    const props = n?.cgn_properties ?? n?.properties ?? {};
    const aliases = Array.isArray(props?.aliases) ? props.aliases.map((a) => String(a).toLowerCase()).join(' ') : '';
    return `${props?.display_name ?? props?.name ?? props?.label ?? ''} ${Array.isArray(labels) ? labels.join(' ') : labels} ${aliases}`.toLowerCase();
  };
  return nodeRows.filter((n) => String(n.cgn_id ?? n.id).toLowerCase().includes(q) || labelOf(n).includes(q));
}

/**
 * Shared OR-token graph matcher used by search_entities and
 * list_context_artifacts: split each query string into lowercase tokens and
 * return the node rows where ANY token is a substring of the node's
 * id/labels/name/aliases haystack. Pass one or many query strings; the result
 * is the union of matches.
 */
export function matchNodesByTokens(db, serverId, bankId, queryStrings) {
  const tokens = (Array.isArray(queryStrings) ? queryStrings : [queryStrings])
    .flatMap((s) => String(s ?? '').toLowerCase().split(/\s+/).filter(Boolean));
  if (tokens.length === 0) return [];
  const allNodes = listNodes(db, serverId, bankId, { limit: 5000 });
  const rows = Array.isArray(allNodes?.data ?? allNodes) ? (allNodes.data ?? allNodes) : [];
  return rows.filter((n) => {
    const id = String(n.cgn_id ?? n.id ?? '').toLowerCase();
    const labels = (n.cgn_labels ?? n.labels ?? []);
    const labelStr = Array.isArray(labels) ? labels.join(' ').toLowerCase() : String(labels ?? '').toLowerCase();
    const props = n.cgn_properties ?? n.properties ?? {};
    const name = String(props?.display_name ?? props?.name ?? props?.label ?? '').toLowerCase();
    const aliases = Array.isArray(props?.aliases) ? props.aliases.join(' ').toLowerCase() : String(props?.aliases ?? '').toLowerCase();
    const haystack = `${id} ${labelStr} ${name} ${aliases}`;
    return tokens.some((t) => haystack.includes(t));
  });
}

/**
 * Edge twin of matchNodesByTokens: OR-token substring match over each edge's
 * id / type / label (label lives in cge_properties.label) / endpoints.
 */
export function matchEdgesByTokens(db, serverId, bankId, queryStrings, edgeTypes = null) {
  const tokens = (Array.isArray(queryStrings) ? queryStrings : [queryStrings])
    .flatMap((s) => String(s ?? '').toLowerCase().split(/\s+/).filter(Boolean));
  if (tokens.length === 0) return [];
  const typeFilter = edgeTypes && edgeTypes.length > 0
    ? new Set(edgeTypes.map((t) => String(t).toLowerCase()))
    : null;
  const allEdges = listEdges(db, serverId, bankId, { limit: 100000 });
  const rows = Array.isArray(allEdges?.data ?? allEdges) ? (allEdges.data ?? allEdges) : [];
  return rows.filter((e) => {
    const type = String(e.cge_type ?? e.type ?? '').toLowerCase();
    if (typeFilter && !typeFilter.has(type)) return false;
    const id = String(e.cge_id ?? e.id ?? '').toLowerCase();
    const label = String(e.cge_properties?.label ?? e.properties?.label ?? '').toLowerCase();
    const source = String(e.cge_source_id ?? e.source_id ?? '').toLowerCase();
    const target = String(e.cge_target_id ?? e.target_id ?? '').toLowerCase();
    const haystack = `${id} ${type} ${label} ${source} ${target}`;
    return tokens.some((t) => haystack.includes(t));
  });
}

/**
 * Path search over the local contextual graph.
 *
 * mode: "shortest" (BFS, cheapest paths first) | "longest" (bounded DFS over
 * simple paths, longest first — for blast-radius questions; longest simple path
 * is NP-hard in general, but these graphs are small and maxDepth-bounded).
 * direction: "directed" (default, follows edge direction) | "any" (traverses
 * edges in both directions — the graph's edges are directed, so callers often
 * need this to find a connection that runs against the arrow).
 *
 * Returns up to maxPaths paths, each an ordered list of hops with edge metadata.
 * Optionally restricted to a set of edge types.
 * Safety cap: PATH_SEARCH_MAX_VISITS bounds DFS work on dense graphs.
 */
const PATH_SEARCH_MAX_VISITS = 10000;

export function buildAdjacency(edgeRows, { edgeTypes, direction }) {
  const edgeTypeSet = edgeTypes && edgeTypes.length > 0 ? new Set(edgeTypes) : null;
  const adj = new Map(); // nodeId -> [{to, edge}]
  const add = (from, to, edge) => {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from).push({ to, edge });
  };
  for (const e of edgeRows) {
    const src = String(e.cge_source_id ?? e.source_id ?? '');
    const tgt = String(e.cge_target_id ?? e.target_id ?? '');
    const type = e.cge_type ?? e.type ?? null;
    if (edgeTypeSet && (type === null || !edgeTypeSet.has(type))) continue;
    add(src, tgt, e);
    if (direction === 'any') add(tgt, src, e);
  }
  return adj;
}

function findPathsInGraph(nodeRows, edgeRows, fromIds, toIds, { maxDepth = 4, maxPaths = 5, edgeTypes = null, mode = 'shortest', direction = 'directed' } = {}) {
  const adj = buildAdjacency(edgeRows, { edgeTypes, direction });
  const fromSet = new Set(fromIds);
  const toSet = new Set(toIds);
  const paths = [];

  if (mode === 'longest') {
    // Bounded DFS over simple paths; collect every path that reaches a target,
    // then keep the longest maxPaths of them. PATH_SEARCH_MAX_VISITS caps work.
    let visits = 0;
    const found = [];
    const dfs = (id, hops, visited) => {
      if (visits >= PATH_SEARCH_MAX_VISITS || found.length >= maxPaths * 20) return; // collect extras, trim later
      visits += 1;
      for (const { to, edge } of adj.get(id) ?? []) {
        if (visited.has(to)) continue; // no cycles within a path
        const nextHops = [...hops, { from: id, to, edge }];
        if (toSet.has(to)) {
          found.push({ hops: nextHops, length: nextHops.length });
        } else if (nextHops.length < maxDepth) {
          const nextVisited = new Set(visited); nextVisited.add(to);
          dfs(to, nextHops, nextVisited);
        }
      }
    };
    for (const start of fromSet) dfs(start, [], new Set([start]));
    found.sort((a, b) => b.length - a.length);
    return found.slice(0, maxPaths);
  }

  // BFS queues: each entry is {id, hops:[{from,to,edge}], visited:Set}
  let frontier = [...fromSet].map((id) => ({ id, hops: [], visited: new Set([id]) }));
  for (let depth = 0; depth < maxDepth && paths.length < maxPaths && frontier.length > 0; depth++) {
    const next = [];
    for (const cur of frontier) {
      for (const { to, edge } of adj.get(cur.id) ?? []) {
        if (cur.visited.has(to)) continue; // no cycles within a path
        const hops = [...cur.hops, { from: cur.id, to, edge }];
        if (toSet.has(to)) {
          paths.push({ hops, length: hops.length });
          if (paths.length >= maxPaths) return paths;
        } else if (depth + 1 < maxDepth) {
          const visited = new Set(cur.visited); visited.add(to);
          next.push({ id: to, hops, visited });
        }
      }
    }
    frontier = next;
  }
  return paths;
}

/**
 * Project a raw graph node's properties down to what an MCP caller needs:
 * identity (display_name/aliases) plus the synthesis refs from provenance
 * (enriched with role/scope/description so the caller can see what each
 * stored patch contains without an extra call).
 * Drops the bulk provenance block (hashes, timestamps, refresh status).
 */
export function trimNodeProps(db, props) {
  const out = {};
  if (props?.display_name ?? props?.name ?? props?.label) out.name = props.display_name ?? props.name ?? props.label;
  if (Array.isArray(props?.aliases) && props.aliases.length) out.aliases = props.aliases;
  const refs = props?.provenance?.model_refs;
  if (Array.isArray(refs) && refs.length) {
    out.synthesis = enrichModelRefs(db, refs);
  }
  return out;
}

/**
 * Project a raw graph edge's properties down to structure + grounding:
 * type/label, the flow metadata, evidence memory ids, and synthesis refs
 * from provenance. Drops `detail` (long prose — that lives in the edge-ctx
 * synthesis, read it via get_context_artifact) and the bulk provenance block.
 */
export function trimEdgeProps(db, props) {
  const out = {};
  for (const k of ['label', 'protocol', 'format', 'frequency', 'auth', 'encryption', 'weight']) {
    if (props?.[k] != null && props[k] !== '') out[k] = props[k];
  }
  if (Array.isArray(props?.evidence) && props.evidence.length) out.evidence = props.evidence;
  const refs = props?.provenance?.model_refs;
  if (Array.isArray(refs) && refs.length) {
    out.synthesis = enrichModelRefs(db, refs);
  }
  return out;
}

/**
 * Enrich provenance model_refs into self-describing patch pointers:
 * { ext_id, model_ext_id, scope, description }. Description is read at request time
 * from the local template row (mm_viewp_description) so template edits
 * propagate without touching derived rows; falls back to the canonical
 * CONTEXTUAL_GRAPH_TEMPLATES definitions. Local DB read only — no Hindsight call.
 */
export function enrichModelRefs(db, refs) {
  const byExtId = new Map();
  try {
    const rows = db.prepare(
      `SELECT mm_ext_id AS ext_id, mm_viewp_description AS description FROM mental_models WHERE mm_is_template = 'true' AND mm_viewp_description IS NOT NULL AND mm_viewp_description != ''`
    ).all();
    for (const r of rows) if (r.ext_id) byExtId.set(String(r.ext_id), r.description);
  } catch { /* table may not exist yet — fall back to canonical defs */ }
  for (const t of CONTEXTUAL_GRAPH_TEMPLATES) {
    if (t.description && !byExtId.has(t.extId)) byExtId.set(t.extId, t.description);
  }
  return refs
    .filter((r) => r?.ext_id)
    .map((r) => {
      const templateExtId = r.model_ext_id || null;
      return {
        ext_id: r.ext_id,
        model_ext_id: templateExtId,
        scope: r.scope ?? null,
        description: templateExtId ? (byExtId.get(String(templateExtId)) ?? null) : null,
      };
    });
}
export { findPathsInGraph, PATH_SEARCH_MAX_VISITS };
