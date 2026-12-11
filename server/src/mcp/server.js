import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { db } from '../db/connection.js';
import { listDocuments } from '../db/crud/documents.js';
import { listServers } from '../db/crud/servers.js';
import { listNodes, listEdges } from '../db/crud/contextual-graph.js';
import { listEdgeTypes } from '../db/crud/edge-types.js';
import { listEntityTypes } from '../db/crud/entity-types.js';
import { listBanks } from '../services/hindsight/banks.js';
import { getMentalModel, searchMentalModels, SEARCH_MENTAL_MODELS_MAX_LIMIT } from '../services/hindsight/mental-models.js';
import { listMentalModels as listLocalMentalModels } from '../db/crud/mental-models.js';
import { listSessionsByServerBank, listStepsForSession, getStep, getSession, updateSession, deleteSessionWithSteps, createSession, createSessionPage, updateCuratedPage } from '../db/crud/research.js';
import { listViewsByBank, getView, createView, updateView, deleteView } from '../db/crud/views.js';
import { listViewGroupsByBank, getViewGroup, createViewGroup, updateViewGroup, deleteViewGroup } from '../db/crud/view-groups.js';
import { computeViewLayout } from '../services/views/layout.js';
import { toEnvelope } from '../services/contextual-graph/to-envelope.js';
import { normalizeEnvelopeForApi } from '../services/contextual-graph/normalize-model-output.js';
import { verifySectionId, makeSectionId, indexEnvelopeSections } from './sections.js';
import { getMemory, getChunk, resolveMemoryEvidence } from '../services/hindsight/evidence.js';
import { createPendingOperation, settlePendingOperation, findByOperationIdFull, listPendingOperations } from '../db/crud/pending-operations.js';
import { randomUUID } from 'crypto';

import { runAsk, AQL_GRAMMAR_TEXT, ENVELOPE_SCHEMA_TEXT, WORKFLOW_TEXT, MERMAID_SYNTAX_INDEX_TEXT, getMermaidSyntaxText } from './aql.js';
import { handleRecall } from '../services/research/handlers/recall.js';
import { resolveMcpScope } from './scope.js';
import { DIAGRAM_TYPE_TO_FRAGMENT } from '../prompts/template-service.js';
import { CONTEXTUAL_GRAPH_TEMPLATES } from '../db/ensure-schema.js';
import { getTemplateScopeMap } from '../db/crud/mental-models.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('mcp');

const unwrap = (result) => result?.data ?? result?.banks ?? result ?? [];

const errorResult = (message) => ({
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
function startTrackedOperation(tool, serverId, bankId, work) {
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
function resolveLocalEntities(db, serverId, bankId, ref) {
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
function matchNodesByTokens(db, serverId, bankId, queryStrings) {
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
function matchEdgesByTokens(db, serverId, bankId, queryStrings, edgeTypes = null) {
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
export const PATH_SEARCH_MAX_VISITS = 10000;

function buildAdjacency(edgeRows, { edgeTypes, direction }) {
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

export function findPathsInGraph(nodeRows, edgeRows, fromIds, toIds, { maxDepth = 4, maxPaths = 5, edgeTypes = null, mode = 'shortest', direction = 'directed' } = {}) {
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
function trimNodeProps(db, props) {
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
function trimEdgeProps(db, props) {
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
function enrichModelRefs(db, refs) {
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

/**
 * Build a fresh McpServer per request (stateless 2026-07-28 pattern:
 * no protocol session, no shared mutable state between calls).
 *
 * Two surfaces share serverInfo.name "architxt" so hosts disambiguate via
 * their own config key, not via the product name:
 *  - createQueryMcpServer  → POST /mcp         (query/knowledge surface)
 *  - createManageMcpServer  → POST /mcp/manage  (instance administration)
 */
function buildServer(instructions) {
  return new McpServer(
    {
      name: 'architxt',
      version: '0.5.3',
    },
    { instructions },
  );
}

/**
 * Query surface (POST /mcp): the cost-aware answer ladder over the context
 * graph, stored context artifacts, evidence, and the async ask tool.
 */
export function createQueryMcpServer() {
  const server = buildServer([
    'COST-AWARE LADDER — every tool description starts with a COST token. Always climb cheapest-first:',
    'COST 0 local DB reads (ms) → COST 0 storage GETs (no LLM) → COST 0 ladder-1 bank probes (search_content keywords / ask_initial question, seconds, PARALLEL-SAFE) → ask mode="shallow" (COST 2 · seconds) → ask mode="deep" (COST 3 · 40-90s · blocking).',
    'LADDER 1 = search_entities ∥ search_content ∥ ask_initial: fire them in ONE parallel block (wall clock = slowest ≈ seconds). ask is SYNCHRONOUS by default: the call blocks and returns the envelope inline, so its cost is paid at the call site. NEVER put ask in a parallel block with cheaper tiers. (async=true exists only as an escape hatch for clients that cannot block; prefer the default.)',
    'Answer workflow: Phase A = ladder 1 (parallel) → get_entity_graph/find_paths → list_context_artifacts → get_context_artifact (+ evidence grounding via get_memory/resolve_memory_evidence). Then DECIDE: if enough, answer now and never call ask. Only if not: Phase B = ONE ask aimed at the named gaps, shallow before deep; never a second ask without asking the user. Full text: architxt://workflow resource.',
    'Instance administration (health, ingested documents) lives on the SEPARATE POST /mcp/manage endpoint — do not look for it here.',
  ].join('\n'));

  server.registerTool(
    'list_servers',
    {
      description: 'COST 0 · local read · ms. List configured Hindsight servers (id, name, base_url). First discovery step: pass an id to list_banks, or omit server_id on other tools to use the MCP default server.',
      inputSchema: {},
    },
    async () => {
      const result = listServers(db, {});
      const rows = unwrap(result).map((s) => ({
        id: s.svr_id,
        name: s.svr_name,
        base_url: s.svr_base_url,
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: rows.length, servers: rows }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_banks',
    {
      description: 'COST 0 · remote list call, no LLM · <1s. List memory banks on a given Hindsight server. Use after list_servers to pick a bank_id when not using the MCP default bank.',
      inputSchema: {
        server_id: z.number().int().describe('Server ID from list_servers'),
      },
    },
    async ({ server_id }) => {
      const result = await listBanks(server_id);
      if (!result.success) return errorResult(result.error || 'listBanks failed');
      const banks = result.banks.map((b) => ({ id: b.id, name: b.name, description: b.description }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: banks.length, banks }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'search_entities',
    {
      description: 'COST 0 · local read · ms. LADDER 1 — resolve a topic/system/technology/integration name to canonical local graph node ids; the entry point of every question (stored knowledge is only queried downstream on entities identified here). query: id/name/label/alias fragment(s), case-insensitive; multi-word matches on ANY word (OR). detail=summary (default) = id/name/labels; detail=full adds properties AND related_patches — the stored synthesis patches already attached to the entity, each {ext_id, role, scope, description} describing what it contains (read via get_context_artifact). ZERO-HIT fallback: if no node matches, the query tokens are matched against the entity-type catalog (list_entity_types — e.g. "service" hits a-svc); on a type hit the response carries matched_types + all nodes of that type plus a hint. If still zero (a concept that lives in stored knowledge, not the graph — e.g. an AcmeCore "Service Element"), do not worry: ask_initial at ladder 1 already probed raw stored memories for exactly this case. Feed resolved ids into get_entity_graph / find_paths / list_context_artifacts.',
      inputSchema: {
        query: z.string().min(1).describe('Id, name, label, or alias fragment(s) to search for (case-insensitive). Multi-word queries match on ANY word (OR), e.g. "payments integration" returns nodes matching either token'),
        server_id: z.number().int().optional().describe('Server id scoping the local graph (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id scoping the local graph (default: MCP default bank)'),
        limit: z.number().int().min(1).max(50).optional().describe('Max matches (default 20)'),
        detail: z.enum(['summary', 'full']).optional().describe('summary = id/name/labels; full adds node properties (default summary)'),
      },
    },
    async ({ query, server_id, bank_id, limit, detail }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      // OR-token matching via the shared matcher (same semantics as list_context_artifacts):
      // "payments integration" hits nodes for either word.
      let matches = matchNodesByTokens(db, scope.server_id, scope.bank_id, query);
      // ZERO-HIT FALLBACK: the query may name a TYPE/kind of thing ("service element
      // specification"), not a specific entity. Match the query tokens against the
      // entity-type catalog (name/description/prefix/archimate element) and, on a hit,
      // return all nodes of the matched type(s) so the caller can proceed down the
      // ladder with real ids instead of escalating to ask.
      let matchedTypes = null;
      if (matches.length === 0) {
        const typeRes = listEntityTypes(db, { orderBy: 'et_type_name' });
        const typeRows = Array.isArray(typeRes?.data ?? typeRes) ? (typeRes.data ?? typeRes) : [];
        const qTokens = String(query).toLowerCase().split(/\s+/).filter(Boolean);
        const typeHits = typeRows.filter((t) => {
          const hay = `${t.et_type_name ?? ''} ${t.et_description ?? ''} ${t.et_id_format_prefix ?? ''} ${t.et_archimate_element ?? ''}`.toLowerCase();
          return qTokens.some((tok) => hay.includes(tok));
        });
        if (typeHits.length > 0) {
          matchedTypes = typeHits.map((t) => ({
            name: t.et_type_name,
            description: t.et_description ?? null,
            id_prefix: t.et_id_format_prefix ?? null,
            archimate_element: t.et_archimate_element ?? null,
          }));
          const typeNames = new Set(typeHits.map((t) => String(t.et_type_name).toLowerCase()));
          const allNodes = listNodes(db, scope.server_id, scope.bank_id, { limit: 5000 });
          const rows = Array.isArray(allNodes?.data ?? allNodes) ? (allNodes.data ?? allNodes) : [];
          matches = rows.filter((n) => {
            const id = String(n.cgn_id ?? n.id ?? '').toLowerCase();
            const labelsRaw = n.cgn_labels ?? n.labels ?? [];
            const labels = (Array.isArray(labelsRaw) ? labelsRaw : [labelsRaw]).map((x) => String(x).toLowerCase());
            return [...typeNames].some((t) => id.startsWith(`${t}:`) || labels.includes(t));
          });
        }
      }
      const capped = matches.slice(0, limit ?? 20);
      const items = capped.map((n) => {
        const labels = n.cgn_labels ?? n.labels ?? [];
        const props = n.cgn_properties ?? n.properties ?? {};
        const base = { id: n.cgn_id ?? n.id, name: props?.display_name ?? props?.name ?? props?.label ?? null, labels: Array.isArray(labels) ? labels : [labels] };
        if (detail === 'full') return { ...base, properties: props, related_patches: enrichModelRefs(db, props?.provenance?.model_refs ?? []) };
        return base;
      });
      const payload = { count: items.length, server_id: scope.server_id, bank_id: scope.bank_id, entities: items };
      if (matchedTypes) {
        payload.matched_types = matchedTypes;
        payload.hint = `no node matched the query text directly; interpreted as entity type(s) "${matchedTypes.map((t) => t.name).join(', ')}" — entities below are nodes of that type. Feed these ids into get_entity_graph / find_paths / list_context_artifacts instead of escalating to ask.`;
      } else if (items.length === 0) {
        payload.hint = 'no graph node OR entity type matched — this is a concept/topic question, not an entity lookup. If you did not already fire ask_initial at ladder 1 with the original question, call it now to probe raw stored memories (seconds); do NOT default to a deep ask. Reserve ask mode="deep" (COST 3, 40-90s) for a named gap after the artifact ladder.';
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_entities',
    {
      description: 'COST 0 · local read · ms. LADDER 1-alt — enumerate the local graph\'s entities (nodes) directly, without a search fragment: "what entities exist", "all components", "everything of type X". Filters: entity_type matches a label/type exactly (see list_entity_types for valid names); query is a case-insensitive substring matched against id, name, and aliases (OR across words). Omit both to page through the whole catalog. Returns { id, name, labels } per entity plus total count for paging. Use when you need the full roster (e.g. to pick anchors for get_entity_graph / list_context_artifacts); for name→id resolution of a known thing use search_entities instead.',
      inputSchema: {
        entity_type: z.string().optional().describe('Only entities carrying this label/entity type (exact match, e.g. "service"). Valid names via list_entity_types'),
        query: z.string().optional().describe('Case-insensitive substring filter over id/name/aliases; multi-word matches on ANY word (OR)'),
        server_id: z.number().int().optional().describe('Server id scoping the local graph (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id scoping the local graph (default: MCP default bank)'),
        limit: z.number().int().min(1).max(200).optional().describe('Page size (default 50)'),
        offset: z.number().int().min(0).optional().describe('Page offset (default 0); combine with the returned total for paging'),
      },
    },
    async ({ entity_type, query, server_id, bank_id, limit, offset }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const pageLimit = limit ?? 50;
      const pageOffset = offset ?? 0;
      const allNodes = listNodes(db, scope.server_id, scope.bank_id, { limit: 10000 });
      const rows = Array.isArray(allNodes?.data ?? allNodes) ? (allNodes.data ?? allNodes) : [];
      const qTokens = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const filtered = rows.filter((n) => {
        const id = String(n.cgn_id ?? n.id ?? '');
        const labelsRaw = n.cgn_labels ?? n.labels ?? [];
        const labels = (Array.isArray(labelsRaw) ? labelsRaw : [labelsRaw]).map(String);
        if (entity_type && !labels.includes(entity_type)) return false;
        if (qTokens.length > 0) {
          const props = n.cgn_properties ?? n.properties ?? {};
          const hay = `${id} ${props?.display_name ?? props?.name ?? props?.label ?? ''} ${(Array.isArray(props?.aliases) ? props.aliases : []).join(' ')}`.toLowerCase();
          if (!qTokens.some((t) => hay.includes(t))) return false;
        }
        return true;
      });
      const total = filtered.length;
      const items = filtered
        .slice(pageOffset, pageOffset + pageLimit)
        .map((n) => {
          const labels = n.cgn_labels ?? n.labels ?? [];
          const props = n.cgn_properties ?? n.properties ?? {};
          return { id: n.cgn_id ?? n.id, name: props?.display_name ?? props?.name ?? props?.label ?? null, labels: Array.isArray(labels) ? labels : [labels] };
        });
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: items.length, total, offset: pageOffset, server_id: scope.server_id, bank_id: scope.bank_id, entities: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'search_edges',
    {
      description: 'COST 0 · local read · ms. LADDER 1b — keyword search across graph EDGES (relationships), the edge twin of search_entities. query: id/type/label/endpoint fragment(s), case-insensitive; multi-word matches on ANY word (OR), e.g. "sync webhook" returns edges matching either token. Use for "which relationships mention X". edge_types: optional subset of list_edge_types to restrict kinds (omit = all). detail=summary (default) = id/source/target/type/label; detail=full adds evidence memory ids + synthesis patch pointers ({ext_id, role, scope, description} — read via get_context_artifact). Resolved edge_ids are valid ref_id inputs for save_view; endpoints resolve via search_entities → get_entity_graph / find_paths.',
      inputSchema: {
        query: z.string().min(1).describe('Edge id, type, label, or endpoint id/name fragment(s) to search for (case-insensitive). Multi-word queries match on ANY word (OR)'),
        server_id: z.number().int().optional().describe('Server id scoping the local graph (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id scoping the local graph (default: MCP default bank)'),
        edge_types: z.array(z.string()).optional().describe('Restrict to these edge types (names from list_edge_types; unknown names are silently dropped). Omit = all types'),
        limit: z.number().int().min(1).max(50).optional().describe('Max matches (default 20)'),
        detail: z.enum(['summary', 'full']).optional().describe('summary = id/source/target/type/label; full adds evidence + synthesis pointers (default summary)'),
      },
    },
    async ({ query, server_id, bank_id, edge_types, limit, detail }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const matches = matchEdgesByTokens(db, scope.server_id, scope.bank_id, query, edge_types ?? null);
      const capped = matches.slice(0, limit ?? 20);
      const items = capped.map((e) => {
        const props = e.cge_properties ?? e.properties ?? {};
        const base = {
          id: e.cge_id ?? e.id,
          source: e.cge_source_id ?? e.source_id,
          target: e.cge_target_id ?? e.target_id,
          type: e.cge_type ?? e.type ?? null,
          label: props?.label ?? null,
        };
        if (detail === 'full') {
          return { ...base, evidence: props?.evidence ?? null, synthesis: enrichModelRefs(db, props?.provenance?.model_refs ?? []) };
        }
        return base;
      });
      const payload = { count: items.length, server_id: scope.server_id, bank_id: scope.bank_id, edges: items };
      if (items.length === 0) {
        payload.hint = 'no graph edge matched — try search_entities for nodes, list_edge_types for valid type names, or get_entity_graph/find_paths to inspect a neighborhood. For concept questions with no graph anchor use ask_initial (ladder 1), not a deep ask.';
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    },
  );

  server.registerTool(
    'get_entity_graph',
    {
      description: 'COST 0 · local read · ms. LADDER 2 — neighborhood of the local graph around an entity resolved by search_entities: what integrates with X, what depends on Y. depth 1-2 (default 1). DETAIL LEVELS: summary (default) = nodes only; skeleton = nodes + ONLY the weighted Hindsight skeleton edges (co-occurrence counts; ~13KB for a 36-node AcmeCore neighborhood vs ~142KB full) sorted by weight desc, with optional min_weight — use this to see the strongest relationships cheaply, then read the edge-ctx synthesis for the pairs that matter via list_context_artifacts scope="edge" + get_context_artifact (canonical typed edges carry synthesis pointers); with_graph = full typed edge set (largest payload — avoid unless needed). limit caps NODES (default 50; it does not bound edge count in with_graph mode). Nodes carry id/name/labels/aliases + synthesis patch pointers; edges carry type/label + flow metadata + evidence memory ids + synthesis patch pointers — each pointer is {ext_id, role, scope, description} telling you WHAT that stored patch contains (read it via get_context_artifact). Long edge prose and bulk provenance are NOT included. For connection questions between two specific entities use find_paths instead of a large dump.',
      inputSchema: {
        entity: z.string().min(1).describe('Entity id or name fragment resolved by search_entities (required)'),
        server_id: z.number().int().optional().describe('Server id scoping the local graph (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id scoping the local graph (default: MCP default bank)'),
        depth: z.number().int().min(1).max(2).optional().describe('Neighborhood depth (default 1, max 2)'),
        limit: z.number().int().min(1).max(200).optional().describe('Max nodes (default 50)'),
        detail: z.enum(['summary', 'skeleton', 'with_graph']).optional().describe('summary = nodes only (default); skeleton = nodes + weighted skeleton edges only, sorted by weight desc (small, relevance-ranked); with_graph = nodes + all typed edges (largest payload)'),
        min_weight: z.number().int().min(1).optional().describe('skeleton detail only: drop skeleton edges below this co-occurrence weight (e.g. min_weight=5 keeps only strong relationships)'),
      },
    },
    async ({ entity, server_id, bank_id, depth, limit, detail, min_weight }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const seed = resolveLocalEntities(db, scope.server_id, scope.bank_id, entity);
      if (seed.length === 0) {
        return { content: [{ type: 'text', text: JSON.stringify({ count: 0, server_id: scope.server_id, bank_id: scope.bank_id, nodes: [], hint: 'no local graph node matched; run search_entities first' }, null, 2) }] };
      }
      const keep = new Set(seed.map((n) => String(n.cgn_id ?? n.id)));
      const allNodes = listNodes(db, scope.server_id, scope.bank_id, { limit: 5000 });
      const nodeRows = Array.isArray(allNodes?.data ?? allNodes) ? (allNodes.data ?? allNodes) : [];
      const allEdges = listEdges(db, scope.server_id, scope.bank_id, { limit: 5000 });
      const edgeRows = Array.isArray(allEdges?.data ?? allEdges) ? (allEdges.data ?? allEdges) : [];
      for (let d = 0; d < (depth ?? 1); d++) {
        for (const e of edgeRows) {
          const src = String(e.cge_source_id ?? e.source_id ?? '');
          const tgt = String(e.cge_target_id ?? e.target_id ?? '');
          if (keep.has(src) || keep.has(tgt)) { keep.add(src); keep.add(tgt); }
        }
      }
      const nodes = nodeRows.filter((n) => keep.has(String(n.cgn_id ?? n.id))).slice(0, limit ?? 50);
      const items = nodes.map((n) => {
        const labels = n.cgn_labels ?? n.labels ?? [];
        const props = n.cgn_properties ?? n.properties ?? {};
        // properties are trimmed server-side: full display_name/aliases plus
        // synthesis ext_ids from provenance; the bulk provenance block is dropped.
        return { id: n.cgn_id ?? n.id, name: props?.display_name ?? props?.name ?? props?.label ?? null, labels: Array.isArray(labels) ? labels : [labels], properties: trimNodeProps(db, props) };
      });
      const payload = { count: items.length, server_id: scope.server_id, bank_id: scope.bank_id, nodes: items };
      if (detail === 'skeleton' || detail === 'with_graph') {
        let edges = edgeRows.filter((e) => keep.has(String(e.cge_source_id ?? '')) && keep.has(String(e.cge_target_id ?? '')));
        if (detail === 'skeleton') {
          // skeleton = only weighted (Hindsight co-occurrence) edges, strongest first
          edges = edges
            .map((e) => ({ e, w: (e.cge_properties ?? e.properties ?? {}).weight }))
            .filter((x) => typeof x.w === 'number')
            .filter((x) => !min_weight || x.w >= min_weight)
            .sort((a, b) => b.w - a.w)
            .map((x) => x.e);
          payload.detail = 'skeleton';
          payload.min_weight = min_weight ?? null;
          payload.hint = 'skeleton edges only (weighted co-occurrence). For typed relationship detail on a pair, read its edge-ctx synthesis via list_context_artifacts scope="edge" + get_context_artifact; use detail=with_graph for the full typed edge set.';
        }
        payload.edges = edges.map((e) => ({ id: e.cge_id ?? e.id, source: e.cge_source_id, target: e.cge_target_id, type: e.cge_type ?? null, properties: trimEdgeProps(db, e.cge_properties ?? e.properties ?? {}) }));
        payload.edge_count = payload.edges.length;
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    },
  );

  server.registerTool(
    'find_paths',
    {
      description: 'COST 0 · local read · ms. LADDER 2b — connection paths between two entities in the local graph, for impact/connection questions ("how are X and Y connected", "what sits between A and B", "what breaks if X changes"). Resolve names with search_entities first; accepts ids or fragments. mode="shortest" (default, BFS) = cheapest connections; mode="longest" = longest simple paths up to max_depth, sorted longest-first — for blast-radius/dependency-chain questions ("what is the widest chain between A and B"). direction="directed" (default, follows edge arrows) | "any" (traverses edges both ways — needed when the connection runs against the arrow). edge_types: subset of list_edge_types (omit = all kinds). max_depth 1-4 (default 3), max_paths 1-10 (default 5). Each hop carries its canonical edge id (edge_id — use it as ref_id in save_view), edge type, label, evidence memory ids, and synthesis patch pointers ({ext_id, role, scope, description}) — read the edge-ctx patch via get_context_artifact and pipe evidence into resolve_memory_evidence to ground each hop.',
      inputSchema: {
        from: z.string().min(1).describe('Starting entity: canonical id (e.g. a-com:COM-AAA) or name/alias fragment resolved by search_entities (required)'),
        to: z.string().min(1).describe('Target entity: same resolution rules as from (required)'),
        mode: z.enum(['shortest', 'longest']).optional().describe('"shortest" (default) = BFS cheapest paths; "longest" = longest simple paths up to max_depth, longest first (blast-radius / longest dependency chain)'),
        direction: z.enum(['directed', 'any']).optional().describe('"directed" (default) follows edge direction; "any" traverses edges in both directions — the graph is directed, so use "any" when the connection may run against the arrow'),
        edge_types: z.array(z.string()).optional().describe('Optional whitelist of edge types — get the valid list from list_edge_types. Omit to traverse all typed edges.'),
        max_depth: z.number().int().min(1).max(4).optional().describe('Maximum hops per path (default 3, max 4)'),
        max_paths: z.number().int().min(1).max(10).optional().describe('Maximum number of paths to return (default 5, max 10)'),
        server_id: z.number().int().optional().describe('Server id scoping the local graph (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id scoping the local graph (default: MCP default bank)'),
      },
    },
    async ({ from, to, mode, direction, edge_types, max_depth, max_paths, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const fromMatches = resolveLocalEntities(db, scope.server_id, scope.bank_id, from);
      const toMatches = resolveLocalEntities(db, scope.server_id, scope.bank_id, to);
      if (fromMatches.length === 0 || toMatches.length === 0) {
        return { content: [{ type: 'text', text: JSON.stringify({ count: 0, server_id: scope.server_id, bank_id: scope.bank_id, paths: [], hint: `no local graph node matched ${fromMatches.length === 0 ? 'from' : 'to'}; run search_entities first` }, null, 2) }] };
      }
      const allNodes = listNodes(db, scope.server_id, scope.bank_id, { limit: 5000 });
      const nodeRows = Array.isArray(allNodes?.data ?? allNodes) ? (allNodes.data ?? allNodes) : [];
      const allEdges = listEdges(db, scope.server_id, scope.bank_id, { limit: 5000 });
      const edgeRows = Array.isArray(allEdges?.data ?? allEdges) ? (allEdges.data ?? allEdges) : [];
      const fromIds = fromMatches.map((n) => String(n.cgn_id ?? n.id));
      const toIds = toMatches.map((n) => String(n.cgn_id ?? n.id));
      const nameOf = (id) => nodeRows.find((n) => String(n.cgn_id ?? n.id) === id)?.cgn_properties?.display_name ?? id;
      const paths = findPathsInGraph(nodeRows, edgeRows, fromIds, toIds, {
        maxDepth: max_depth ?? 3,
        maxPaths: max_paths ?? 5,
        edgeTypes: edge_types ?? null,
        mode: mode ?? 'shortest',
        direction: direction ?? 'directed',
      });
      const items = paths.map((p) => ({
        length: p.length,
        hops: p.hops.map((h) => ({
          from: h.from,
          from_name: nameOf(h.from),
          to: h.to,
          to_name: nameOf(h.to),
          edge_id: String(h.edge.cge_id ?? h.edge.id ?? ''),
          edge_type: h.edge.cge_type ?? h.edge.type ?? null,
          label: h.edge.cge_properties?.label ?? h.edge.properties?.label ?? null,
          evidence: h.edge.cge_properties?.evidence ?? h.edge.properties?.evidence ?? null,
          synthesis: enrichModelRefs(db, h.edge.cge_properties?.provenance?.model_refs ?? h.edge.properties?.provenance?.model_refs ?? []),
        })),
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: items.length, mode: mode ?? 'shortest', direction: direction ?? 'directed', from: fromIds, to: toIds, server_id: scope.server_id, bank_id: scope.bank_id, paths: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'common_links',
    {
      description: 'COST 0 · local read · ms. LADDER 2c — entities shared by two entities\' neighborhoods: "what do X and Y both connect to". Set intersection over the direct neighbors of each (direction=any intersects both endpoints of every edge either way; directed counts an edge as outgoing from its source only). Resolve names with search_entities first; accepts ids or fragments. Returns the shared neighbor ids + names and the edges that touch both sides, so you can see HOW they overlap without dumping two get_entity_graph neighborhoods. edge_types whitelist applies; limit caps shared neighbors (default 50).',
      inputSchema: {
        from: z.string().min(1).describe('First entity: canonical id or name/alias fragment (required)'),
        to: z.string().min(1).describe('Second entity: same resolution rules (required)'),
        direction: z.enum(['directed', 'any']).optional().describe('"any" (default) treats an edge as touching both endpoints; "directed" counts only outgoing edges from each entity'),
        edge_types: z.array(z.string()).optional().describe('Optional whitelist of edge types — valid values from list_edge_types'),
        limit: z.number().int().min(1).max(200).optional().describe('Max shared neighbors returned (default 50)'),
        server_id: z.number().int().optional().describe('Server id scoping the local graph (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id scoping the local graph (default: MCP default bank)'),
      },
    },
    async ({ from, to, direction, edge_types, limit, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const fromMatches = resolveLocalEntities(db, scope.server_id, scope.bank_id, from);
      const toMatches = resolveLocalEntities(db, scope.server_id, scope.bank_id, to);
      if (fromMatches.length === 0 || toMatches.length === 0) {
        return { content: [{ type: 'text', text: JSON.stringify({ count: 0, server_id: scope.server_id, bank_id: scope.bank_id, shared: [], hint: `no local graph node matched ${fromMatches.length === 0 ? 'from' : 'to'}; run search_entities first` }, null, 2) }] };
      }
      const allNodes = listNodes(db, scope.server_id, scope.bank_id, { limit: 5000 });
      const nodeRows = Array.isArray(allNodes?.data ?? allNodes) ? (allNodes.data ?? allNodes) : [];
      const allEdges = listEdges(db, scope.server_id, scope.bank_id, { limit: 5000 });
      const edgeRows = Array.isArray(allEdges?.data ?? allEdges) ? (allEdges.data ?? allEdges) : [];
      const nameOf = (id) => nodeRows.find((n) => String(n.cgn_id ?? n.id) === id)?.cgn_properties?.display_name ?? id;
      const edgeTypeSet = edge_types?.length ? new Set(edge_types) : null;
      const neighboursOf = (ids) => {
        const set = new Set();
        for (const e of edgeRows) {
          const src = String(e.cge_source_id ?? e.source_id ?? '');
          const tgt = String(e.cge_target_id ?? e.target_id ?? '');
          const type = e.cge_type ?? e.type ?? null;
          if (edgeTypeSet && (type === null || !edgeTypeSet.has(type))) continue;
          if (direction === 'directed') {
            if (ids.includes(src)) set.add(tgt); // directed: outgoing targets only
          } else {
            if (ids.includes(src)) { set.add(tgt); set.add(src); }
            if (ids.includes(tgt)) set.add(src);
          }
        }
        return set;
      };
      const fromIds = fromMatches.map((n) => String(n.cgn_id ?? n.id));
      const toIds = toMatches.map((n) => String(n.cgn_id ?? n.id));
      const a = neighboursOf(fromIds);
      const b = neighboursOf(toIds);
      const sharedIds = [...a].filter((id) => b.has(id) && !fromIds.includes(id) && !toIds.includes(id));
      sharedIds.sort();
      const capped = sharedIds.slice(0, limit ?? 50);
      return {
        content: [{ type: 'text', text: JSON.stringify({
          count: capped.length,
          total_shared: sharedIds.length,
          from: fromIds,
          to: toIds,
          server_id: scope.server_id,
          bank_id: scope.bank_id,
          shared: capped.map((id) => ({ id, name: nameOf(id) })),
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'graph_stats',
    {
      description: 'COST 0 · local read · ms. LADDER 2d — degree summary for the local graph (or one entity): in/out/total degree, and edge counts broken down by edge type. Use for triage on larger graphs — "which entities have the most integrations", "is X a hub" — without dumping get_entity_graph detail=with_graph. With `entity` (id or name fragment, resolved like search_entities) returns that one node\'s breakdown; without it returns the top nodes by total degree across the scope plus overall counts. direction="any" folds in/out together; edge_types whitelist applies. limit caps the ranked node list (default 20, max 100).',
      inputSchema: {
        entity: z.string().min(1).optional().describe('Optional single entity (canonical id or name/alias fragment) — when given, returns only that node\'s degree breakdown'),
        direction: z.enum(['directed', 'any']).optional().describe('"directed" (default) reports in/out separately; "any" folds both directions into one total'),
        edge_types: z.array(z.string()).optional().describe('Optional whitelist of edge types — valid values from list_edge_types'),
        limit: z.number().int().min(1).max(100).optional().describe('Max nodes in the ranked list when no entity is given (default 20)'),
        server_id: z.number().int().optional().describe('Server id scoping the local graph (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id scoping the local graph (default: MCP default bank)'),
      },
    },
    async ({ entity, direction, edge_types, limit, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const allNodes = listNodes(db, scope.server_id, scope.bank_id, { limit: 5000 });
      const nodeRows = Array.isArray(allNodes?.data ?? allNodes) ? (allNodes.data ?? allNodes) : [];
      const allEdges = listEdges(db, scope.server_id, scope.bank_id, { limit: 5000 });
      const edgeRows = Array.isArray(allEdges?.data ?? allEdges) ? (allEdges.data ?? allEdges) : [];
      const nameOf = (id) => nodeRows.find((n) => String(n.cgn_id ?? n.id) === id)?.cgn_properties?.display_name ?? id;
      const edgeTypeSet = edge_types?.length ? new Set(edge_types) : null;
      const stats = new Map(); // id -> {in, out, byType:{}}
      const bump = (id, dir, type) => {
        if (!stats.has(id)) stats.set(id, { in: 0, out: 0, byType: {} });
        const s = stats.get(id);
        s[dir] += 1;
        if (type) s.byType[type] = (s.byType[type] ?? 0) + 1;
      };
      for (const e of edgeRows) {
        const src = String(e.cge_source_id ?? e.source_id ?? '');
        const tgt = String(e.cge_target_id ?? e.target_id ?? '');
        const type = e.cge_type ?? e.type ?? null;
        if (edgeTypeSet && (type === null || !edgeTypeSet.has(type))) continue;
        bump(src, 'out', type);
        bump(tgt, 'in', type);
        if (direction === 'any') { bump(src, 'in', type); bump(tgt, 'out', type); }
      }
      if (entity) {
        const matches = resolveLocalEntities(db, scope.server_id, scope.bank_id, entity);
        if (matches.length === 0) {
          return { content: [{ type: 'text', text: JSON.stringify({ count: 0, server_id: scope.server_id, bank_id: scope.bank_id, hint: 'no local graph node matched entity; run search_entities first' }, null, 2) }] };
        }
        const nodes = matches.map((n) => {
          const id = String(n.cgn_id ?? n.id);
          const s = stats.get(id) ?? { in: 0, out: 0, byType: {} };
          return { id, name: nameOf(id), in_degree: s.in, out_degree: s.out, total_degree: s.in + s.out, by_type: s.byType };
        });
        return { content: [{ type: 'text', text: JSON.stringify({ server_id: scope.server_id, bank_id: scope.bank_id, direction: direction ?? 'directed', nodes }, null, 2) }] };
      }
      const ranked = [...stats.entries()]
        .map(([id, s]) => ({ id, name: nameOf(id), in_degree: s.in, out_degree: s.out, total_degree: s.in + s.out, by_type: s.byType }))
        .sort((a, b) => b.total_degree - a.total_degree)
        .slice(0, limit ?? 20);
      return {
        content: [{ type: 'text', text: JSON.stringify({
          server_id: scope.server_id,
          bank_id: scope.bank_id,
          direction: direction ?? 'directed',
          node_count: nodeRows.length,
          edge_count: edgeRows.filter((e) => !edgeTypeSet || edgeTypeSet.has(e.cge_type ?? e.type ?? null)).length,
          top_by_degree: ranked,
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'search_content',
    {
      description: `COST 0 · hybrid keyword+vector search (BM25 + vector, RRF-fused) on the Hindsight bank, no LLM · <1s. LADDER 1-content — the stored-knowledge twin of search_entities: pass KEYWORD / TOPIC TERMS (e.g. "refund policy", "schema migration", "webhook retry") — NOT a natural-language question (that is ask_initial's job, also at ladder 1) — and get back ranked mental-model ids { id, name, source_query, snippet, score (0..1, comparable only within one result set), updated_at } plus total. This is the discovery step for stored content that has no local graph link (previously required reading every model's full content). CONVERGENCE: feed selected ids into list_context_artifacts models=[...] to merge them as synthesis rows, then read them with get_context_artifact. Knobs: limit (default 10, max ${SEARCH_MENTAL_MODELS_MAX_LIMIT}), tags + tags_match (any|all|any_strict|all_strict|exact, default any) and tag_groups (JSON-encoded compound filter) restrict to tagged models. Requires Hindsight 1.3.2+.`,
      inputSchema: {
        query: z.string().min(1).describe('Keyword / topic terms to search stored mental-model content for (e.g. "refund policy", "schema migration"). Keyword search, not a question — for a natural-language question use ask_initial (ladder 1), not this tool'),
        limit: z.number().int().min(1).max(SEARCH_MENTAL_MODELS_MAX_LIMIT).optional().describe(`Max results (default 10, max ${SEARCH_MENTAL_MODELS_MAX_LIMIT})`),
        tags: z.array(z.string().min(1)).optional().describe('Only return mental models carrying these tags'),
        tags_match: z.enum(['any', 'all', 'any_strict', 'all_strict', 'exact']).optional().describe("How tags match the model's tags (default 'any'; 'any'/'all' also return untagged models, the _strict modes and 'exact' do not)"),
        tag_groups: z.string().optional().describe('JSON-encoded compound tag filter, same shape as recall tag_groups, e.g. [{"or":[{"tags":["user:kate"],"match":"all_strict"},{"tags":["team"]}]}]'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ query, limit, tags, tags_match, tag_groups, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const result = await searchMentalModels(scope.server_id, scope.bank_id, {
        q: query, limit, tags, tags_match, tag_groups,
      });
      if (!result.success) return errorResult(result.error || 'search_content failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({
          server_id: scope.server_id,
          bank_id: scope.bank_id,
          count: result.results.length,
          total: result.total,
          results: result.results,
          converge_via_hint: 'list_context_artifacts models=[<id>, ...] then get_context_artifact artifact_id=<id>',
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'ask_initial',
    {
      description: 'COST 0 · raw-memory probe · seconds (not an LLM synthesis). LADDER 1 — the question-shaped entry point, parallel-safe: fire together with search_entities + search_content in ONE block (wall clock = slowest of the three ≈ seconds). Takes a natural-language question or concept (e.g. "how does Payments integrate with Ledger?", "AcmeCore Service Element") and returns the top raw stored memories as a trimmed markdown table — pinned to low search budget, small token cap (≈ top 3 rows), observations only, source-facts section omitted, so the payload stays tiny. Result carries a memories array of {id, when} aligned row-for-row with the table for citation; read any row in full with get_memory. This is a DISCOVERY probe to see what raw knowledge exists — do NOT treat its output as the final answer. If it shows a real gap, the answer path continues through list_context_artifacts/get_context_artifact and, only for a named gap, ONE ask (shallow before deep) in Phase B. No envelope ceremony here — flat rows only.',
      inputSchema: {
        question: z.string().min(1).describe('Natural-language question or concept to probe stored raw memories for (this IS the question-shaped tool — unlike search_content which takes keywords only)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ question, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      // Pinned for latency + small payload: low budget, ~top-3-rows token cap,
      // observations only, source-facts section dropped (MCP path).
      const result = await handleRecall(scope.server_id, scope.bank_id, question, {
        budget: 'low',
        max_tokens: 900,
        types: ['observation'],
        include_source_facts: false,
      });
      if (!result.success) return errorResult(result.error || 'ask_initial failed');
      const narrative = result.narratives?.[0]?.narrative ?? '';
      return {
        content: [{ type: 'text', text: JSON.stringify({
          server_id: scope.server_id,
          bank_id: scope.bank_id,
          row_count: result.memories?.length ?? 0,
          memories: result.memories ?? [],
          table: narrative,
          read_via_hint: 'read one row in full with get_memory memory_id=<id>',
          note: 'discovery probe only — final answers come from the artifact ladder or ONE Phase-B ask',
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_edge_types',
    {
      description: 'COST 0 · local read · ms. Edge/relationship type catalog (name + description per type). Call BEFORE find_paths when using the edge_types filter so you pass valid names (unknown names are silently dropped); also shows what relationship kinds exist in the local graph at all.',
      inputSchema: {},
    },
    async () => {
      const result = listEdgeTypes(db, { orderBy: 'edt_type_name' });
      const rows = Array.isArray(result?.data ?? result) ? (result.data ?? result) : [];
      const items = rows.map((r) => ({ name: r.edt_type_name, description: r.edt_description ?? null, archimate_relationship: r.edt_archimate_relationship ?? null }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: items.length, edge_types: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_entity_types',
    {
      description: 'COST 0 · local read · ms. Entity type catalog — the classification groups behind node labels and id prefixes (e.g. Application Component, Service, Database). Use to interpret the labels returned by search_entities / get_entity_graph / find_paths.',
      inputSchema: {},
    },
    async () => {
      const result = listEntityTypes(db, { orderBy: 'et_type_name' });
      const rows = Array.isArray(result?.data ?? result) ? (result.data ?? result) : [];
      const items = rows.map((r) => ({ name: r.et_type_name, description: r.et_description ?? null, id_prefix: r.et_id_format_prefix ?? null, archimate_element: r.et_archimate_element ?? null }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: items.length, entity_types: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_context_artifacts',
    {
      description: 'COST 0 · local read + optional COST 0 storage GETs · ms. LADDER 3 — stored context ARTIFACTS attached to the local graph. Each synthesis row carries a first-class `scope`: "node" = knowledge about ONE entity (summaries, capabilities — read these for "what is X"), "edge" = knowledge about a RELATIONSHIP between two entities (integration, connections, data flows — read these for "how does X connect/integrate with Y"; rows also carry edge_id and both endpoints). query_result = saved research steps, view = saved diagrams, curated_page = lowest priority. Call ONCE with entities=[resolved ids from search_entities] (OR-token, case-insensitive). Omitting entities dumps ALL artifacts in scope — resolved_entities=null in the result flags a dropped scope, so always pass entities. Use scope=node|edge to filter syntheses by role (default all). CONVERGENCE: also pass models=[mental-model ext_ids from search_content] to merge those bank-side syntheses into the list as kind=synthesis rows with content_location="hindsight" (de-duped against local rows). After listing, READ the row ids with get_context_artifact — both node rows (entity questions) AND edge rows (integration/connection questions). Results ordered by kind priority synthesis → query_result → view → curated_page, newest first (bank model rows appended after local rows within synthesis). MANDATORY before any ask — artifacts are the default answer path.',
      inputSchema: {
        entities: z.array(z.string().min(1)).optional().describe('REQUIRED in the Phase-A workflow: graph entity names/ids resolved by search_entities — scope artifacts to these (OR-token case-insensitive; artifacts linked to ANY matched node are returned). Omit ONLY for a deliberate unscoped dump of all artifacts in scope'),
        kinds: z.array(z.enum(['synthesis', 'query_result', 'view', 'curated_page'])).optional().describe("Artifact kinds to include (default: all four, ordered synthesis → query_result → view → curated_page)"),
        scope: z.enum(['node', 'edge', 'seed']).optional().describe('Filter syntheses by derivation scope: node = per-entity knowledge, edge = per-relationship knowledge (both endpoints), seed = discovery candidates. Applies to kind=synthesis rows only (default: all scopes)'),
        limit: z.number().int().min(1).max(100).optional().describe('Max artifacts total (default 50)'),
        models: z.array(z.string().min(1)).optional().describe('Mental-model ext_ids from search_content to merge into the list as bank-side synthesis rows (content_location="hindsight", scope=null). Local graph-linked rows win on id collision. Omit for a purely local listing'),
        server_id: z.number().int().optional().describe('Server id scoping the local graph/artifacts (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id scoping the local graph/artifacts (default: MCP default bank)'),
      },
    },
    async ({ entities, kinds, scope: scopeFilter, limit, models, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const templateScopeMap = getTemplateScopeMap(db);
      // Derivation scope per artifact row, derived from the template ext_id
      // (node/edge/seed) — never from parsing the ext_id pattern.
      const scopeOf = (templateExtId) => (templateExtId ? templateScopeMap.get(templateExtId) : null) ?? 'node';
      const max = limit ?? 50;
      const wantedKinds = kinds?.length ? kinds : ['synthesis', 'query_result', 'view', 'curated_page'];
      const KIND_ORDER = { synthesis: 0, query_result: 1, view: 2, curated_page: 3 };

      // Resolve entity args to canonical graph node ids via the shared OR-token matcher.
      let nodeIds = null; // null = all scope
      let matchedNodes = [];
      if (entities?.length) {
        matchedNodes = matchNodesByTokens(db, scope.server_id, scope.bank_id, entities);
        nodeIds = matchedNodes.map((n) => String(n.cgn_id ?? n.id));
        if (nodeIds.length === 0) {
          return { content: [{ type: 'text', text: JSON.stringify({ count: 0, server_id: scope.server_id, bank_id: scope.bank_id, resolved_entities: [], artifacts: [] }, null, 2) }] };
        }
      }

      // Synthesis ext_ids generated by the contextual graph are recorded on the graph
      // nodes/edges themselves: properties.provenance.model_refs[] = [{model_ext_id, ext_id, scope}].
      // That is the primary link; the ext_id pattern entity-summary-{node-id} is the fallback.
      const provenanceRefs = []; // { ext_id, model_ext_id, scope, node_id, edge_id? }
      if (nodeIds !== null) {
        const nodeIdSet = new Set(nodeIds);
        for (const n of matchedNodes) {
          const props = n.cgn_properties ?? n.properties ?? {};
          const refs = props?.provenance?.model_refs;
          if (Array.isArray(refs)) {
            for (const r of refs) {
              if (r && typeof r.ext_id === 'string' && r.ext_id) {
                provenanceRefs.push({ ext_id: r.ext_id, model_ext_id: r.model_ext_id ?? null, scope: r.scope ?? null, node_id: String(n.cgn_id ?? n.id) });
              }
            }
          }
        }
        // edge syntheses (edge-ctx-{source}|{target}) hang off edges touching a matched node
        const edgesR = listEdges(db, scope.server_id, scope.bank_id, { limit: 5000 });
        const edges = Array.isArray(edgesR?.data ?? edgesR) ? (edgesR.data ?? edgesR) : [];
        for (const e of edges) {
          const src = String(e.cge_source_id ?? e.source_id ?? '');
          const tgt = String(e.cge_target_id ?? e.target_id ?? '');
          if (!nodeIdSet.has(src) && !nodeIdSet.has(tgt)) continue;
          const props = e.cge_properties ?? e.properties ?? {};
          const refs = props?.provenance?.model_refs;
          if (Array.isArray(refs)) {
            for (const r of refs) {
              if (r && typeof r.ext_id === 'string' && r.ext_id) {
                provenanceRefs.push({ ext_id: r.ext_id, model_ext_id: r.model_ext_id ?? null, scope: r.scope ?? null, node_id: nodeIdSet.has(src) ? src : tgt, edge_id: String(e.cge_id ?? e.id ?? '') });
              }
            }
          }
        }
      }

      const artifacts = [];

      // syntheses: local mental_models (non-template) linked to matched graph nodes.
      // Linkage (in priority order):
      //   1. node properties.provenance.model_refs[].ext_id (set by add-context)
      //   2. mental_model_entities → entities.ent_entity_id
      //   3. ext_id pattern entity-summary-{node-id} (exact suffix match)
      if (wantedKinds.includes('synthesis')) {
        const listed = listLocalMentalModels(db, { limit: 1000 });
        const models = Array.isArray(listed) ? listed : (listed?.data ?? []);
        // template ext_id → template description, read from local template rows (fallback: canonical defs)
        const descByExtId = new Map();
        try {
          for (const r of db.prepare(`SELECT mm_ext_id AS ext_id, mm_viewp_description AS description FROM mental_models WHERE mm_is_template = 'true' AND mm_viewp_description IS NOT NULL AND mm_viewp_description != ''`).all()) {
            if (r.ext_id) descByExtId.set(String(r.ext_id), r.description);
          }
        } catch { /* ignore */ }
        for (const t of CONTEXTUAL_GRAPH_TEMPLATES) if (t.description && !descByExtId.has(t.extId)) descByExtId.set(t.extId, t.description);
        const localExtIds = new Set(models.filter((m) => String(m.mm_is_template) !== 'true' && m.mm_is_template !== true).map((m) => String(m.mm_ext_id ?? '')));
        const refByExtId = new Map(provenanceRefs.map((r) => [r.ext_id, r]));
        for (const m of models) {
          // mm_is_template is a TEXT column ('true'/'false'); accept boolean rows too
          if (String(m.mm_is_template) === 'true' || m.mm_is_template === true) continue;
          const linked = (m.mm_entities ?? []).map((e) => String(e.entity_id ?? e.ent_entity_id ?? ''));
          const extLink = String(m.mm_ext_id ?? '');
          const ref = refByExtId.get(extLink);
          const extNode = extLink.match(/^entity-summary-(.+)$/)?.[1] ?? null;
          const hitNode = nodeIds === null
            ? true
            : ref !== undefined
              || (extNode !== null && nodeIds.includes(extNode))
              || nodeIds.some((nid) => linked.includes(nid) || extLink.endsWith(`-${nid}`));
          if (!hitNode) continue;
          const templateExtId = ref?.model_ext_id ?? m.mm_ext_id ?? null;
          artifacts.push({
            kind: 'synthesis', id: m.mm_ext_id, name: m.mm_name ?? m.mm_ext_id,
            scope: scopeOf(templateExtId),
            model_ext_id: templateExtId,
            description: templateExtId ? (descByExtId.get(String(templateExtId)) ?? null) : null,
            entity_links: ref ? [ref.node_id, ...linked] : linked, created_at: m.mm_created_at, updated_at: m.mm_updated_at,
            read_via: `get_context_artifact artifact_id=${m.mm_ext_id}`,
          });
        }
        // Provenance refs that point at graph-generated syntheses with NO local mental_models
        // row (models live in Hindsight; local DB only holds templates) are listed from the
        // graph provenance itself, so entity-scoped listing still surfaces them.
        if (nodeIds !== null) {
          const seen = new Set(artifacts.filter((a) => a.kind === 'synthesis').map((a) => a.id));
          for (const r of provenanceRefs) {
            if (seen.has(r.ext_id) || localExtIds.has(r.ext_id)) continue;
            seen.add(r.ext_id);
            const refTemplateExtId = r.model_ext_id || null;
            artifacts.push({
              kind: 'synthesis', id: r.ext_id,
              name: `Synthesis ${r.ext_id} (${refTemplateExtId ?? 'contextual'})`,
              scope: scopeOf(refTemplateExtId),
              model_ext_id: refTemplateExtId, scope_tag: r.scope,
              description: refTemplateExtId ? (descByExtId.get(String(refTemplateExtId)) ?? null) : null,
              entity_links: [r.node_id],
              ...(r.edge_id ? { edge_id: r.edge_id } : {}),
              content_location: 'hindsight',
              read_via: `get_context_artifact artifact_id=${r.ext_id}`,
            });
          }
        }
      }

      // query_result + curated_page: research-session steps for this scope.
      if (wantedKinds.includes('query_result') || wantedKinds.includes('curated_page')) {
        const sessionsR = listSessionsByServerBank(db, scope.server_id, scope.bank_id);
        const sessions = Array.isArray(sessionsR) ? sessionsR : (sessionsR?.data ?? []);
        for (const s of sessions) {
          const stepsR = listStepsForSession(db, s.rs_id ?? s.id);
          const steps = Array.isArray(stepsR) ? stepsR : (stepsR?.data ?? []);
          for (const st of steps) {
            const isPage = st.rstep_action_type === 'curated_page';
            const kind = isPage ? 'curated_page' : 'query_result';
            if (!wantedKinds.includes(kind)) continue;
            if (isPage && !st.rstep_visible_to_user) continue;
            // entity link: session scope entity ids + step viewpoint ids + provenance refs
            // recorded on the referenced graph nodes (scope may carry {node_id}).
            const links = [
              ...(Array.isArray(s.rs_scope_entity_ids) ? s.rs_scope_entity_ids : []),
              ...(Array.isArray(st.rstep_viewpoint_ids) ? st.rstep_viewpoint_ids : []),
            ].map(String);
            const provenanceNodeIds = provenanceRefs.map((r) => r.node_id);
            if (nodeIds !== null && !links.some((l) => nodeIds.includes(l)) && !provenanceNodeIds.some((l) => nodeIds.includes(l))) continue;
            artifacts.push({
              kind, id: `rstep:${st.rstep_id}`, name: st.rstep_title || st.rstep_intent_text?.slice(0, 80) || `step ${st.rstep_id}`,
              ...(st.rstep_description ? { description: st.rstep_description } : {}),
              session: s.rs_title ?? `session ${s.rs_id ?? s.id}`,
              entity_links: links, status: st.rstep_status, created_at: st.rstep_created_at,
            });
          }
        }
      }

      // views: saved graph diagrams for this scope.
      if (wantedKinds.includes('view')) {
        const viewsR = listViewsByBank(db, { server_id: scope.server_id, bank_id: scope.bank_id });
        const views = Array.isArray(viewsR) ? viewsR : (viewsR?.data ?? []);
        const groupsR = listViewGroupsByBank(db, { server_id: scope.server_id, bank_id: scope.bank_id });
        const groups = Array.isArray(groupsR) ? groupsR : (groupsR?.data ?? []);
        const groupById = new Map(groups.map((g) => [g.vgrp_id, g]));
        for (const v of views) {
          // views link to graph via view_graph node ids; if entity-scoped, keep only those touching matched nodes (empty/unparseable graph = not entity-linked, drop)
          let vNodes = [];
          try { vNodes = (typeof v.view_graph === 'string' ? JSON.parse(v.view_graph) : v.view_graph)?.nodes?.map((n) => String(n.ref_id ?? n.id ?? n.cgn_id ?? '')) ?? []; } catch { /* ignore */ }
          if (nodeIds !== null && !vNodes.some((nid) => nodeIds.includes(nid))) continue;
          const grp = v.view_group_id ? groupById.get(v.view_group_id) : null;
          artifacts.push({
            kind: 'view', id: `view:${v.view_id}`, name: v.view_name,
            ...(v.view_description ? { description: v.view_description } : {}),
            ...(grp ? { group_id: `vg:${grp.vgrp_id}`, group: grp.vgrp_name } : {}),
            diagram_type: v.view_diagram_type,
            entity_links: vNodes, updated_at: v.view_updated_at, created_at: v.view_created_at,
          });
        }
      }

      // CONVERGENCE: merge bank-side mental models selected via search_content
      // (models=[ext_ids]) into the list as synthesis rows. Local rows win on
      // id collision (de-dupe by ext_id). A fetch failure must NOT fail the
      // whole listing — it is reported in models_error instead.
      let modelRows = [];
      let modelsError = null;
      if (models?.length && wantedKinds.includes('synthesis')) {
        const localIds = new Set(artifacts.filter((a) => a.kind === 'synthesis').map((a) => a.id));
        const wanted = [...new Set(models.map(String))].filter((id) => id && !localIds.has(id));
        const fetched = [];
        for (const extId of wanted) {
          const res = await getMentalModel(scope.server_id, scope.bank_id, extId, { detail: 'metadata' });
          if (res.success && res.mentalModel) {
            fetched.push(res.mentalModel);
          } else {
            modelsError = modelsError || res.error || `getMentalModel failed for ${extId}`;
            logger.warn('list_context_artifacts model fetch failed', { server_id: scope.server_id, bank_id: scope.bank_id, extId, error: res.error });
          }
        }
        modelRows = fetched.map((m) => ({
          kind: 'synthesis',
          id: m.id ?? m.ext_id,
          name: m.name ?? m.id ?? m.ext_id,
          scope: null, // bank-side models carry no local derivation scope
          content_location: 'hindsight',
          source_query: m.source_query ?? null,
          tags: Array.isArray(m.tags) ? m.tags : [],
          updated_at: m.updated_at ?? m.last_refreshed_at ?? null,
          created_at: m.created_at ?? null,
          entity_links: [],
          read_via: `get_context_artifact artifact_id=${m.id ?? m.ext_id}`,
        }));
      }

      // Order by kind priority, then newest first; cap total.
      // Apply the derivation-scope filter to synthesis rows (node/edge/seed) —
      // bank-side model rows have scope=null and survive only when no scope
      // filter is set (they have no local derivation scope to match).
      if (scopeFilter) {
        for (const a of artifacts) if (a.kind === 'synthesis' && a.scope !== scopeFilter) a._drop = true;
        for (const r of modelRows) r._drop = true; // scope=null never matches a filter
      }
      const kept = [...artifacts, ...modelRows].filter((a) => !a._drop);
      for (const a of kept) delete a._drop;
      kept.sort((a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || String(b.updated_at ?? b.created_at ?? '').localeCompare(String(a.updated_at ?? a.created_at ?? '')));
      const capped = kept.slice(0, max);
      const payload = { count: capped.length, server_id: scope.server_id, bank_id: scope.bank_id, resolved_entities: nodeIds, artifacts: capped };
      if (models?.length) {
        payload.models = { requested: models.length, merged: modelRows.length, ...(modelsError ? { error: modelsError } : {}) };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    },
  );

  server.registerTool(
    'get_context_artifact',
    {
      description: 'COST 0 · storage GET, no LLM call · ms-s. LADDER 4 — read ONE artifact by the id from list_context_artifacts. Uniform read for all four kinds; response carries { kind, id, name, entity_links, envelope } where envelope is the canonical UnifiedEnvelope. Synthesis content is served from Hindsight as a bounded storage GET (not an LLM call); query_result/curated_page/view are local reads (views expose the stored graph — nodes/edges as canonical refs incl. hindsight skeleton edges — plus snapshot metadata; the rendered diagram is read in the architxt UI). Syntheses are ALWAYS served content-only (stored model content + id/name) — there is no raw mode: the full Hindsight payload (source_query, reflect_response with raw retrieved memories) can be 300KB+ and breaks MCP clients that truncate large tool results. Use detail=provenance if you need the derivation metadata. detail=metadata = row only (default summary = metadata + envelope).',
      inputSchema: {
        artifact_id: z.string().min(1).describe('Artifact id from list_context_artifacts (e.g. "entity-summary-a-com:COM-AAB" for synthesis, "rstep:123", "view:abc")'),
        detail: z.enum(['metadata', 'summary', 'provenance']).optional().describe('metadata = row metadata only, no envelope; summary (default) = metadata + envelope (synthesis envelope is content-only); provenance = synthesis derivation metadata instead of the envelope: source_query, trigger, outcome, based_on/evidence ids, delta operations — the reflect_response text blob is dropped to stay small'),
        server_id: z.number().int().optional().describe('Server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank id (default: MCP default bank)'),
      },
    },
    async ({ artifact_id, detail, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const wantEnvelope = detail !== 'metadata' && detail !== 'provenance';

      const json = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
      const base = { server_id: scope.server_id, bank_id: scope.bank_id };

      // kind prefixes used by list_context_artifacts: rstep:<id>, view:<id>; synthesis ids are bare ext_ids
      if (artifact_id.startsWith('rstep:')) {
        const stepId = Number(artifact_id.slice(6));
        const stepR = getStep(db, stepId);
        const step = stepR?.data ?? stepR;
        if (!step) return errorResult(`artifact not found: ${artifact_id}`);
        const isPage = step.rstep_action_type === 'curated_page';
        const kind = isPage ? 'curated_page' : 'query_result';
        return json({
          ...base, kind, id: artifact_id,
          name: step.rstep_title || step.rstep_intent_text?.slice(0, 80) || `step ${stepId}`,
          ...(step.rstep_description ? { description: step.rstep_description } : {}),
          status: step.rstep_status, created_at: step.rstep_created_at,
          entity_links: [...(Array.isArray(step.rstep_viewpoint_ids) ? step.rstep_viewpoint_ids : [])].map(String),
          ...(wantEnvelope && step.rstep_envelope ? { envelope: normalizeEnvelopeForApi(typeof step.rstep_envelope === 'string' ? JSON.parse(step.rstep_envelope) : step.rstep_envelope) } : {}),
        });
      }

      if (artifact_id.startsWith('view:')) {
        const viewId = artifact_id.slice(5);
        const viewR = getView(db, viewId);
        const view = viewR?.data ?? viewR;
        if (!view) return errorResult(`artifact not found: ${artifact_id}`);
        let snapshots = [];
        try {
          const tl = typeof view.view_timeline === 'string' ? JSON.parse(view.view_timeline) : view.view_timeline;
          snapshots = (Array.isArray(tl) ? tl : []).map((s) => ({ id: s.id ?? s.vsnap_id, name: s.name, created_at: s.created_at ?? s.vsnap_created_at }));
        } catch { /* ignore */ }
        let group = null;
        if (view.view_group_id) {
          const grpR = getViewGroup(db, view.view_group_id);
          const grp = grpR?.data ?? grpR;
          if (grp) group = { group_id: `vg:${grp.vgrp_id}`, group: grp.vgrp_name };
        }
        return json({
          ...base, kind: 'view', id: artifact_id, name: view.view_name,
          ...(view.view_description ? { description: view.view_description } : {}),
          ...(group ?? {}),
          diagram_type: view.view_diagram_type,
          updated_at: view.view_updated_at,
          graph: view.view_graph || { nodes: [], edges: [] },
          snapshots,
          note: 'Stored graph (nodes/edges as canonical refs — includes auto-attached hindsight skeleton edges). Layout and the rendered diagram (mermaid/svg) are read in the architxt UI.',
        });
      }

      // synthesis: bare mental-model ext_id, content served from Hindsight
      const result = await getMentalModel(scope.server_id, scope.bank_id, artifact_id, { detail: 'full' });
      if (!result.success) return errorResult(result.error || 'get_context_artifact failed for synthesis');
      let model = result.mentalModel ?? result.data;
      if (model && typeof model === 'object') {
        if (detail === 'provenance') {
          // Derivation metadata only: keep the small provenance fields, drop the
          // bulk reflect_response text blob (can be 100KB+) that breaks clients.
          const { id, name, created_at, last_refreshed_at, last_full_refreshed_at, last_memory_seen_at, last_refresh_failed_at, source_query, trigger, is_stale, tags, max_tokens, reflect_response } = model;
          // based_on entries are grouped by type ({ world: [...], observation: [...] })
          // and each entry carries the full retrieved memory text — keep ids only.
          const stripMem = (m) => (typeof m === 'object' && m !== null ? { id: m.id, type: m.type, context: m.context } : m);
          const rawBasedOn = reflect_response?.based_on;
          const basedOn = Array.isArray(rawBasedOn)
            ? rawBasedOn.map(stripMem)
            : (rawBasedOn && typeof rawBasedOn === 'object'
              ? Object.fromEntries(Object.entries(rawBasedOn).map(([k, v]) => [k, Array.isArray(v) ? v.map(stripMem) : v]))
              : rawBasedOn);
          const rr = reflect_response && typeof reflect_response === 'object'
            ? { ...reflect_response, text: undefined, structured_output: undefined, based_on: basedOn }
            : undefined;
          model = { id, name, created_at, last_refreshed_at, last_full_refreshed_at, last_memory_seen_at, last_refresh_failed_at, source_query, trigger, is_stale, tags, max_tokens, reflect_response: rr };
          return json({ ...base, kind: 'synthesis', id: artifact_id, name: model?.name ?? artifact_id, provenance: model });
        }
        // Always content-only: keep only the fields a caller needs to consume the
        // model; drop the bulk fields (source_query prompt, reflect_response with
        // raw retrieved memories, etc.). There is no raw mode — full payloads are
        // 300KB+ and get truncated by MCP clients, producing unparseable JSON.
        const { id, name, content, tags, max_tokens, last_refreshed_at, last_full_refreshed_at, created_at } = model;
        model = { id, name, content, tags, max_tokens, last_refreshed_at, last_full_refreshed_at, created_at };
      }
      return json({
        ...base, kind: 'synthesis', id: artifact_id, name: model?.name ?? artifact_id,
        ...(wantEnvelope && model ? { envelope: model } : {}),
        ...(wantEnvelope ? {} : { mental_model: model }),
      });
    },
  );

  server.registerTool(
    'list_synthesis_templates',
    {
      description: 'COST 0 · local read · ms. Synthesis TEMPLATES architxt can derive — each row carries its derivation `scope`: "node" = per-entity shapes (entity summary, capabilities), "edge" = per-relationship shape (edge context for a source→target pair), "seed" = discovery. This is what list_context_artifacts kind=synthesis rows return: role, scope, ext_id pattern, source AQL query, scope settings (max_tokens, refresh mode). Use before list_context_artifacts to know what to look for — edge-scope syntheses answer integration/connection questions between two entities; node-scope syntheses describe a single entity. No Hindsight call.',
      inputSchema: {
        role: z.string().optional().describe('Filter by template ext_id pattern (e.g. entity-summary-{entity-id}, edge-ctx-{source-id}|{target-id})'),
        scope: z.enum(['node', 'edge', 'seed']).optional().describe('Filter by derivation scope: node = per-entity, edge = per-relationship, seed = discovery'),
      },
    },
    async ({ role, scope: scopeFilter }) => {
      const templateScopeMap = getTemplateScopeMap(db);
      let templates = CONTEXTUAL_GRAPH_TEMPLATES.map((t) => ({
        role: t.extId,
        scope: templateScopeMap.get(t.extId) ?? (t.role === 'sys_edge_context' ? 'edge' : 'node'),
        ext_id_pattern: t.extId,
        name_pattern: t.name,
        description: t.description ?? null,
        source_query: t.sourceQuery,
        max_tokens: t.maxTokens,
        refresh_mode: t.refreshMode,
        exclude_all_mental_models: t.excludeAllMentalModels,
      }));
      if (role) {
        const q = role.toLowerCase();
        templates = templates.filter((t) => t.role.toLowerCase().includes(q));
      }
      if (scopeFilter) templates = templates.filter((t) => t.scope === scopeFilter);
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: templates.length, templates }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'ask',
    {
      description: 'COST 3 · LLM synthesis · 40-90s — the most expensive tool on this server, and now it BLOCKS: the call does not return until the answer is ready, so the 40-90s is paid at the call site (never fire it in parallel with cheaper tiers). GATE: call only after the full COST-0 ladder (search_entities → get_entity_graph/find_paths → list_context_artifacts → get_context_artifact) and only for a NAMED gap; prefer mode="shallow" (COST 2 · raw-memory lookup · seconds) first; at most ONE deep call per question unless the user approves more. Ask architxt a question in plain natural language (e.g. "summarize AcmeCore", "how does Payments integrate with Ledger?") — optionally structured with AQL #narrative/#graph/#table/#diagram blocks and [[Entity (type:id)]] references (see aql://grammar) — and get the canonical UnifiedEnvelope (narratives/graph/tables/diagrams) as JSON inline; every section carries a deterministic id (<kind><index>-<hash8>) listed in the top-level sections index, the result carries top-level queried_at, edge sections keep their evidence memory ids, and mode="shallow" additionally returns a memories array aligned with the result rows for selective citation; save selected sections later with save_curated_page; internally it searches the stored knowledge and synthesizes. Pass async=true only if the caller cannot wait (long-running clients): then it returns an operation_id immediately and you poll get_operation — the default synchronous path is preferred because the latency is then visible at the call. Knobs: budget (low=fast/cheap, mid=default, high=exhaustive/token-heavy), max_tokens (default 4096; too low truncates, too high risks output-limit errors on broad questions), fact_types (default ["observation"]), exclude_mental_models (default false). NL here is a QUESTION, not a graph filter — select graph nodes with search_entities/get_entity_graph. Cite the mental-model ext_ids / memory ids (evidence arrays) behind each claim. Invalid AQL returns parser errors.',
      inputSchema: {
        question: z.string().min(1).describe('Plain natural-language question for architxt — or AQL text with #blocks to structure the answer (see aql://grammar resource)'),
        mode: z.enum(['shallow', 'deep']).optional().describe("'shallow' = COST 2, raw stored memories as a markdown results table (no LLM synthesis, seconds — answer in envelope.narratives[0].narrative, other sections empty; source-facts section omitted on the MCP surface). 'deep' = COST 3, full UnifiedEnvelope synthesis (default; 40-90s blocking). Use shallow to check what raw knowledge exists for a gap before committing to a deep synthesis. Result carries section_counts ({narrative, graph, table, diagram}) + sections index so you can see which kinds came back"),
        async: z.boolean().optional().describe('Default false = SYNCHRONOUS: the call blocks 40-90s (deep) / seconds (shallow) and returns the envelope inline. Set true only for clients that cannot block: returns an operation_id immediately, poll with get_operation'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
        budget: z.enum(['low', 'mid', 'high']).optional().describe("Stored-knowledge search depth behind the answer: 'low' = quick, few memories; 'mid' = balanced (default); 'high' = exhaustive, slow and token-heavy — can exceed LLM output limits on broad questions"),
        max_tokens: z.number().int().min(256).max(32768).optional().describe('Max LLM output tokens for the answer (default 4096). Lower = shorter/cheaper answers; higher risks output-limit errors on broad questions'),
        fact_types: z.array(z.string()).optional().describe("Which memory categories to retrieve when synthesizing: 'observation' (raw facts, default), 'world_knowledge', 'mental_model'. Default ['observation']"),
        exclude_mental_models: z.boolean().optional().describe('If true, previously-synthesized mental models are NOT used as context (default false = they are included, giving continuity but possible stale assumptions)'),
      },
    },
    async ({ question, mode, async: wantAsync, server_id, bank_id, budget, max_tokens, fact_types, exclude_mental_models }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const work = runAsk(db, scope.server_id, scope.bank_id, question, { mode, budget, max_tokens, fact_types, exclude_mental_models })
        .then((result) => (result.ok
          ? { success: true, data: { queried_at: result.queried_at, envelope: result.envelope, sections: result.sections, section_counts: result.section_counts, memories: result.memories } }
          : { success: false, error: `AQL error: ${(result.errors ?? []).join('; ')}` }));
      // Default SYNCHRONOUS: await the work so the latency is paid at the call site.
      // async=true keeps the old handle+polling escape hatch for non-blocking clients.
      if (!wantAsync) {
        const result = await work;
        if (!result.success) return errorResult(result.error);
        return {
          content: [{ type: 'text', text: JSON.stringify({
            status: 'completed',
            mode: mode === 'shallow' ? 'shallow' : 'deep',
            server_id: scope.server_id,
            bank_id: scope.bank_id,
            queried_at: result.data.queried_at,
            envelope: result.data.envelope,
            sections: result.data.sections,
            section_counts: result.data.section_counts,
            ...(result.data.memories ? { memories: result.data.memories } : {}),
          }, null, 2) }],
        };
      }
      const handle = startTrackedOperation('ask', scope.server_id, scope.bank_id, work);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ...handle, status: 'running', server_id: scope.server_id, bank_id: scope.bank_id, hint: 'poll get_operation with this operation_id; on completed, result.data.envelope holds the UnifiedEnvelope' }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'get_operation',
    {
      description: 'COST 0 · local read · ms. Poll an async ask call by operation_id: status running|completed|failed, result payload when completed, error when failed. Safe to poll repeatedly; lookup is by operation_id.',
      inputSchema: {
        operation_id: z.string().min(1).describe('operation_id returned by an async ask call'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ operation_id }) => {
      const found = findByOperationIdFull(db, operation_id);
      if (!found.success) return errorResult(found.error || 'get_operation failed');
      const row = found.data;
      if (!row) return errorResult(`Unknown operation_id: ${operation_id}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({ operation: row }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_operations',
    {
      description: 'COST 0 · local read · ms. List recent MCP-originated operations (mcp:ask), newest first, with status — see running/completed async ask calls.',
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe('Max rows (default 10)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ limit, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const listed = listPendingOperations(db, scope.server_id, scope.bank_id, { limit: limit ?? 10, actionPrefix: 'mcp:' });
      if (!listed.success) return errorResult(listed.error || 'list_operations failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: listed.data.length, server_id: scope.server_id, bank_id: scope.bank_id, operations: listed.data }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_sessions',
    {
      description: 'COST 0 · local read · ms. List research sessions (workspaces) in the resolved scope, newest first: id, title, status, scope entity ids, created/updated. Use before save_curated_page to pick the workspace session_id — or to confirm which session a curated page lives in. Omit server_id/bank_id to use the MCP default scope.',
      inputSchema: {
        status: z.enum(['active', 'closed', 'archived']).optional().describe('Filter by session status (default: all)'),
        limit: z.number().int().min(1).max(100).optional().describe('Max rows (default 50)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ status, limit, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const listed = listSessionsByServerBank(db, scope.server_id, scope.bank_id);
      const rows = Array.isArray(listed?.data ?? listed) ? (listed.data ?? listed) : [];
      const items = rows
        .filter((s) => !status || s.rs_status === status)
        .slice(0, limit ?? 50)
        .map((s) => ({
          id: s.rs_id,
          title: s.rs_title,
          status: s.rs_status,
          ...(s.rs_description ? { description: s.rs_description } : {}),
          scope_entity_ids: s.rs_scope_entity_ids ?? [],
          created_at: s.rs_created_at,
          updated_at: s.rs_updated_at,
        }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: items.length, server_id: scope.server_id, bank_id: scope.bank_id, sessions: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'create_session',
    {
      description: 'COST 0 · local write · ms. Create a new research session (workspace) in the resolved scope and return its id — pass that id as session_id to save_curated_page. Minimal input: a title. Optional scope_entity_ids attaches graph entities to the session scope.',
      inputSchema: {
        title: z.string().min(1).describe('Session (workspace) title'),
        description: z.string().optional().describe('Optional free-text description'),
        scope_entity_ids: z.array(z.string().min(1)).optional().describe('Optional graph entity ids to scope the session to'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ title, description, scope_entity_ids, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const created = createSession(db, {
        rs_title: title.trim(),
        rs_description: description ?? null,
        rs_server_id: scope.server_id,
        rs_bank_id: scope.bank_id,
        rs_viewpoint_ids: [],
        rs_scope_entity_ids: scope_entity_ids ?? null,
        rs_status: 'active',
      });
      if (!created.success) return errorResult(created.error || 'createSession failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({ status: 'created', session: { id: created.data, title: title.trim(), server_id: scope.server_id, bank_id: scope.bank_id } }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'update_session',
    {
      description: 'COST 0 · local write · ms. Patch a research session (workspace) in the resolved scope — the same updates the UI performs: rename it and/or set its description (pass empty string to clear). PARTIAL update: only supplied fields are written. Status/scope changes (archive/restore) are parked until the UI exposes them via MCP. The session must exist in the resolved scope.',
      inputSchema: {
        session_id: z.number().int().describe('Session id as returned by create_session / list_sessions'),
        title: z.string().min(1).optional().describe('New session (workspace) title'),
        description: z.string().optional().describe('New session description; pass empty string to clear'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ session_id, title, description, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const existing = getSession(db, session_id);
      const row = existing?.data ?? existing;
      if (!row || row.rs_server_id !== scope.server_id || row.rs_bank_id !== scope.bank_id) {
        return errorResult(`session ${session_id} not found in resolved scope (server ${scope.server_id}, bank ${scope.bank_id})`);
      }
      const updates = {};
      if (title !== undefined) updates.rs_title = title.trim();
      if (description !== undefined) updates.rs_description = description.trim() || null;
      if (Object.keys(updates).length === 0) return errorResult('No fields to update (supply title and/or description)');
      const updated = updateSession(db, session_id, updates);
      if (!updated?.success) return errorResult(updated?.error || 'updateSession failed');
      const refreshedR = getSession(db, session_id);
      const refreshed = refreshedR?.data ?? refreshedR;
      return {
        content: [{ type: 'text', text: JSON.stringify({ status: 'updated', session: { id: session_id, title: refreshed.rs_title, ...(refreshed.rs_description ? { description: refreshed.rs_description } : {}) } }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'delete_session',
    {
      description: 'COST 0 · local write · ms. Permanently delete a research session (workspace) and cascade-delete its steps, chats and curated pages — the same irreversible delete the UI confirms with "This action cannot be undone". Requires confirm: true; without it the call is rejected and nothing is deleted. The session must exist in the resolved scope. There is no archive/restore via MCP (parked for UI parity) — deletion is final.',
      inputSchema: {
        session_id: z.number().int().describe('Session id as returned by create_session / list_sessions'),
        confirm: z.boolean().describe('Must be true to permanently delete the session and all its steps/chats/pages'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ session_id, confirm, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      if (confirm !== true) {
        return errorResult('delete_session is permanent (cascades steps, chats, curated pages). Pass confirm: true to proceed.');
      }
      const existing = getSession(db, session_id);
      const row = existing?.data ?? existing;
      if (!row || row.rs_server_id !== scope.server_id || row.rs_bank_id !== scope.bank_id) {
        return errorResult(`session ${session_id} not found in resolved scope (server ${scope.server_id}, bank ${scope.bank_id})`);
      }
      const steps = listStepsForSession(db, session_id);
      const stepRows = Array.isArray(steps?.data ?? steps) ? (steps.data ?? steps) : [];
      const deleted = deleteSessionWithSteps(db, session_id);
      if (!deleted?.success) return errorResult(deleted?.error || 'deleteSessionWithSteps failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({ status: 'deleted', session: { id: session_id, title: row.rs_title }, cascaded_steps: stepRows.length }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'save_view',
    {
      description: 'COST 0 · local write · ms. Create a view (views-page item) from canonical graph references — no evidence needed, the view stores references to the contextual graph, not content. Resolve node ids FIRST with search_entities (names/labels → canonical node ids, cgn_id); get_entity_graph/find_paths give canonical edge ids (cge_id) and from/to endpoints. Pass BARE canonical ids; the server derives view-local ids and prefixes internally. Nodes: [{ ref_id: "<cgn_id>", name?, label?, entity_type? }]. Edges — three modes: (a) edges: "all" attaches every graph edge (typed + hindsight skeleton) whose endpoints are both in nodes[] (induced subgraph; capped at 500 auto-attached, skipped count reported); (b) edges as a list — items may be { ref_id: "<cge_id>", source_ref_id, target_ref_id, type?, label? } (exact edge, from find_paths hop edge_id / get_entity_graph) OR endpoint-addressed { source_ref_id, target_ref_id, type?, label? } with no ref_id, in which case ALL graph edges matching that directed pair (optionally filtered by type) are attached — this is the shape of ask graph-section edges, so they drop straight in; pairs with no matching graph edge are reported as unresolved_edge_pairs, not silently dropped; (c) edges omitted = skeleton-only. Every node/edge id must exist in the resolved scope — unknown ids are rejected, and both edge endpoints must be in nodes[]. For every included node pair whose canonical hindsight skeleton edge (hindsight-<idA>-<idB>) exists in the graph, that skeleton edge is auto-attached (reported as skeleton_edges_attached) unless already present — matching UI behaviour. diagram_type one of flowchart|sequenceDiagram|erDiagram|classDiagram|stateDiagram|timeline (default flowchart). Layout is optional; default empty positions + zeroed viewport. Returns the new view id (view:<uuid>) — also visible via list_context_artifacts kind=view.',
      inputSchema: {
        name: z.string().min(1).describe('View name'),
        description: z.string().optional().describe('Optional short description shown alongside the view in list_context_artifacts kind=view — helps pick the right view when several exist (same role as mental-model descriptions)'),
        nodes: z.array(z.object({
          ref_id: z.string().min(1).describe('Canonical graph node id (cgn_id) this node references — as returned by search_entities / get_entity_graph'),
          name: z.string().optional().describe('Display name (defaults to ref_id)'),
          label: z.string().optional().describe('Label (defaults to name)'),
          entity_type: z.string().optional().describe('Entity type label (e.g. "Application Component")'),
        })).min(1).max(1000).describe('Entity nodes to include, by canonical node id (max 1000)'),
        edges: z.union([
          z.literal('all').describe('Attach EVERY graph edge (typed cge edges + hindsight skeleton) whose endpoints are both in nodes[] — the induced subgraph of the selected nodes (auto-attached typed edges capped at 500, skipped count reported as edges_skipped_over_cap)'),
          z.array(z.object({
            ref_id: z.string().min(1).optional().describe('Canonical graph edge id (cge_id) this edge references — as returned by get_entity_graph / find_paths. Omit when addressing the edge by endpoints instead.'),
            source_ref_id: z.string().min(1).optional().describe('Canonical source node id (cgn_id). Required unless ref_id is given.'),
            target_ref_id: z.string().min(1).optional().describe('Canonical target node id (cgn_id). Required unless ref_id is given.'),
            type: z.string().optional().describe('Edge type (cge_type) — filters endpoint-addressed resolution to matching rows; also stored as edge_type'),
            label: z.string().optional().describe('Edge label'),
          }).refine((e) => e.ref_id || (e.source_ref_id && e.target_ref_id), { message: 'each edge item needs ref_id or both source_ref_id + target_ref_id' })).max(500).describe('Edges to include. ref_id = exact edge; source_ref_id+target_ref_id (+optional type) = attach all graph edges matching that directed pair (ask graph-section edges have this shape). Both endpoint nodes must be in nodes[]'),
        ]).optional().describe('"all" for the induced subgraph of nodes[], an explicit list (default: omitted = hindsight skeleton edges only)'),
        diagram_type: z.enum(['flowchart', 'sequenceDiagram', 'erDiagram', 'classDiagram', 'stateDiagram', 'timeline']).optional().describe('Diagram type (default flowchart)'),
        group_id: z.string().optional().describe('Optional view group id (vg:<uuid> from list_view_groups) to file this view under; omit to leave the view in the default "Views WIP" group'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ name, description, nodes, edges, diagram_type, group_id, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);

      // Resolve the target group: default group ("Views WIP") when omitted.
      const groupsR = listViewGroupsByBank(db, { server_id: scope.server_id, bank_id: scope.bank_id });
      const groups = Array.isArray(groupsR) ? groupsR : (groupsR?.data ?? []);
      let groupRow = groups.find((g) => g.vgrp_name === 'Views WIP') ?? groups[0] ?? null;
      if (group_id !== undefined) {
        const gid = String(group_id).replace(/^vg:/, '');
        const found = groups.find((g) => g.vgrp_id === gid);
        if (!found) return errorResult(`View group not found in scope: ${group_id} (list_view_groups for ids)`);
        groupRow = found;
      }

      // Validate references against the resolved local graph.
      const nodeRows = listNodes(db, scope.server_id, scope.bank_id, { limit: 100000 });
      const allNodes = Array.isArray(nodeRows?.data ?? nodeRows) ? (nodeRows.data ?? nodeRows) : [];
      const knownNodeIds = new Set(allNodes.map((n) => String(n.cgn_id ?? n.id)));
      const edgeRows = listEdges(db, scope.server_id, scope.bank_id, { limit: 100000 });
      const allEdges = Array.isArray(edgeRows?.data ?? edgeRows) ? (edgeRows.data ?? edgeRows) : [];
      const knownEdgeIds = new Set(allEdges.map((e) => String(e.cge_id ?? e.id)));

      const viewNodes = [];
      const nodeIdSet = new Set();
      const nodeRefSet = new Set();
      for (const n of nodes) {
        if (!knownNodeIds.has(n.ref_id)) return errorResult(`Unknown node ref_id: ${n.ref_id} (resolve ids with search_entities first)`);
        if (nodeRefSet.has(n.ref_id)) return errorResult(`Duplicate node ref_id: ${n.ref_id} (each canonical graph node may appear only once per view)`);
        // View-local id is derived from the canonical id — callers never see or set it.
        const localId = `entity-${n.ref_id}`;
        if (nodeIdSet.has(localId)) return errorResult(`Duplicate view node id: ${localId}`);
        nodeIdSet.add(localId);
        nodeRefSet.add(n.ref_id);
        const displayName = n.name ?? n.ref_id;
        viewNodes.push({
          id: localId,
          ref_id: n.ref_id,
          type: 'entity',
          name: displayName,
          label: n.label ?? displayName,
          entity_type: n.entity_type ?? 'entity',
          properties: { display_name: displayName, aliases: [displayName, n.ref_id] },
          style: {},
        });
      }
      const viewNodeRefs = new Set(nodes.map((n) => n.ref_id));
      const viewEdges = [];
      const edgeIdsOnView = new Set();
      const unresolvedEdgePairs = [];

      logger.info({
        service: 'save_view',
        stage: 'input',
        name: name.trim(),
        scope: { server_id: scope.server_id, bank_id: scope.bank_id },
        graphCounts: { nodesInDb: allNodes.length, edgesInDb: allEdges.length },
        inputNodes: nodes.map((n) => n.ref_id),
        edgesArg: edges === 'all' ? 'all' : (Array.isArray(edges) ? edges : 'omitted'),
        inputEdges: Array.isArray(edges) ? edges.map((e) => ({ ref_id: e.ref_id, source_ref_id: e.source_ref_id, target_ref_id: e.target_ref_id, type: e.type })) : edges,
      }, 'save_view input');

      const pushEdgeFromRow = (edgeRow, overrideLabel, overrideType) => {
        const edgeId = String(edgeRow.cge_id ?? edgeRow.id);
        if (edgeIdsOnView.has(edgeId)) return false;
        const sourceRef = edgeRow.cge_source_id ?? edgeRow.source_id;
        const targetRef = edgeRow.cge_target_id ?? edgeRow.target_id;
        const props = edgeRow.cge_properties ?? edgeRow.properties ?? {};
        viewEdges.push({
          id: edgeId,
          ref_id: edgeId,
          type: 'default',
          source: `entity-${sourceRef}`,
          target: `entity-${targetRef}`,
          source_ref_id: sourceRef,
          target_ref_id: targetRef,
          label: overrideLabel ?? props.label ?? undefined,
          edge_type: overrideType ?? edgeRow.cge_type ?? edgeRow.type ?? undefined,
          properties: { ...props },
        });
        edgeIdsOnView.add(edgeId);
        return true;
      };

      // Explicit edge list: ref_id items attach the exact edge; endpoint-addressed
      // items (no ref_id) attach every graph edge matching the directed pair
      // (optionally filtered by type) — the shape ask graph-section edges have.
      const explicitEdges = Array.isArray(edges) ? edges : [];
      logger.info({ service: 'save_view', stage: 'explicit-edges-start', count: explicitEdges.length }, 'save_view explicit edges');
      for (const e of explicitEdges) {
        if (e.ref_id) {
          if (!knownEdgeIds.has(e.ref_id)) return errorResult(`Unknown edge ref_id: ${e.ref_id} (read edge ids with get_entity_graph/find_paths)`);
          const sourceLocal = `entity-${e.source_ref_id ?? ''}`;
          const targetLocal = `entity-${e.target_ref_id ?? ''}`;
          if (e.source_ref_id && e.target_ref_id && (!nodeIdSet.has(sourceLocal) || !nodeIdSet.has(targetLocal))) return errorResult(`Edge ${e.ref_id} references a node not in nodes[] (${e.source_ref_id} → ${e.target_ref_id})`);
          if (e.source_ref_id && (!knownNodeIds.has(e.source_ref_id) || !knownNodeIds.has(e.target_ref_id))) return errorResult(`Edge ${e.ref_id} has unknown endpoint ref (${e.source_ref_id} → ${e.target_ref_id})`);
          const row = allEdges.find((r) => String(r.cge_id ?? r.id) === e.ref_id);
          const pushed = row
            ? pushEdgeFromRow(row, e.label, e.type ?? undefined)
            : (() => {
                viewEdges.push({
                  id: e.ref_id,
                  ref_id: e.ref_id,
                  type: 'default',
                  source: sourceLocal,
                  target: targetLocal,
                  source_ref_id: e.source_ref_id,
                  target_ref_id: e.target_ref_id,
                  label: e.label || undefined,
                  edge_type: e.type || undefined,
                  properties: { directed: true, label: e.label ?? '', detail: '' },
                });
                edgeIdsOnView.add(e.ref_id);
                return true;
              })();
          void pushed;
        } else {
          if (!knownNodeIds.has(e.source_ref_id) || !knownNodeIds.has(e.target_ref_id)) return errorResult(`Edge has unknown endpoint ref (${e.source_ref_id} → ${e.target_ref_id})`);
          if (!nodeIdSet.has(`entity-${e.source_ref_id}`) || !nodeIdSet.has(`entity-${e.target_ref_id}`)) return errorResult(`Edge references a node not in nodes[] (${e.source_ref_id} → ${e.target_ref_id})`);
          const matches = allEdges.filter((r) => {
            if ((r.cge_source_id ?? r.source_id) !== e.source_ref_id) return false;
            if ((r.cge_target_id ?? r.target_id) !== e.target_ref_id) return false;
            if (e.type && (r.cge_type ?? r.type) !== e.type) return false;
            return true;
          });
          logger.info({ service: 'save_view', stage: 'endpoint-match', source_ref_id: e.source_ref_id, target_ref_id: e.target_ref_id, type: e.type ?? null, matches: matches.length, sampleEdgeFields: allEdges[0] ? { cge_id: allEdges[0].cge_id, cge_source_id: allEdges[0].cge_source_id, source_id: allEdges[0].source_id, cge_type: allEdges[0].cge_type, type: allEdges[0].type } : null }, 'save_view endpoint matching');
          if (matches.length === 0) {
            unresolvedEdgePairs.push({ source_ref_id: e.source_ref_id, target_ref_id: e.target_ref_id, type: e.type ?? null });
            continue;
          }
          for (const m of matches) pushEdgeFromRow(m, e.label, e.type ?? undefined);
        }
      }

      // Auto-attach edges for included node pairs, matching UI behaviour
      // (selecting entities pulls in the pair relationships). Iterate the
      // graph's edges once — O(E), not O(n²·E). Mode depends on the edges arg:
      // "all" = induced subgraph (every edge with both endpoints on the view,
      // typed auto-attach capped at 500 with skipped count reported); omitted
      // = hindsight skeleton edges only (previous behaviour). The edge row is
      // attached if it exists (any label — even stale), and caller-supplied /
      // explicit edges take precedence on ref_id collision.
      const allMode = edges === 'all';
      const AUTO_CAP = 500;
      let skeletonAttached = 0;
      let autoAttached = 0;
      let skippedOverCap = 0;
      logger.info({ service: 'save_view', stage: 'auto-attach-start', allMode, totalGraphEdges: allEdges.length, viewNodeRefs: [...viewNodeRefs] }, 'save_view auto-attach');
      for (const edgeRow of allEdges) {
        const edgeId = String(edgeRow.cge_id ?? edgeRow.id);
        if (edgeIdsOnView.has(edgeId)) continue;
        const isSkeleton = edgeId.startsWith('hindsight-');
        if (!allMode && !isSkeleton) continue;
        const sourceRef = edgeRow.cge_source_id ?? edgeRow.source_id;
        const targetRef = edgeRow.cge_target_id ?? edgeRow.target_id;
        if (!viewNodeRefs.has(sourceRef) || !viewNodeRefs.has(targetRef)) continue;
        if (!isSkeleton) {
          if (autoAttached >= AUTO_CAP) { skippedOverCap += 1; continue; }
          autoAttached += 1;
        }
        const props = edgeRow.cge_properties ?? edgeRow.properties ?? {};
        viewEdges.push({
          id: edgeId,
          ref_id: edgeId,
          type: 'default',
          source: `entity-${sourceRef}`,
          target: `entity-${targetRef}`,
          source_ref_id: sourceRef,
          target_ref_id: targetRef,
          label: props.label || undefined,
          edge_type: isSkeleton ? 'hindsight' : (edgeRow.cge_type ?? edgeRow.type ?? undefined),
          properties: isSkeleton
            ? { directed: false, label: props.label ?? '', weight: props.weight ?? null, provenance: props.provenance ?? { source: 'hindsight' } }
            : { ...props },
        });
        edgeIdsOnView.add(edgeId);
        if (isSkeleton) skeletonAttached += 1;
      }

      const created = createView(db, {
        server_id: scope.server_id,
        bank_id: scope.bank_id,
        name: name.trim(),
        description: description?.trim() || null,
        diagram_type: diagram_type ?? 'flowchart',
        ...(groupRow ? { group_id: groupRow.vgrp_id } : {}),
        graph: { nodes: viewNodes, edges: viewEdges },
        layout: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
      });
      logger.info({
        service: 'save_view',
        stage: 'persisted',
        name: name.trim(),
        createSuccess: created.success,
        createError: created.error ?? null,
        viewId: created.success ? created.data : null,
        builtNodes: viewNodes.length,
        builtEdges: viewEdges.length,
        builtEdgeIds: viewEdges.map((e) => e.ref_id),
        skeletonAttached,
        autoAttached,
        skippedOverCap,
        unresolvedEdgePairs,
      }, 'save_view persisted');
      if (!created.success) return errorResult(created.error || 'createView failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'created',
          view: {
            id: `view:${created.data}`, name: name.trim(), diagram_type: diagram_type ?? 'flowchart',
            ...(description?.trim() ? { description: description.trim() } : {}),
            ...(groupRow ? { group_id: `vg:${groupRow.vgrp_id}`, group: groupRow.vgrp_name } : {}),
            nodes: viewNodes.length, edges: viewEdges.length,
            skeleton_edges_attached: skeletonAttached,
            ...(allMode ? { edges_auto_attached: autoAttached, edges_skipped_over_cap: skippedOverCap } : {}),
            ...(unresolvedEdgePairs.length > 0 ? { unresolved_edge_pairs: unresolvedEdgePairs } : {}),
            server_id: scope.server_id, bank_id: scope.bank_id,
          },
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'update_view',
    {
      description: 'COST 0 · local write · ms. Patch an existing view created by save_view (get ids via list_context_artifacts kind=view). PARTIAL update: only supplied fields are written — layout-only does not touch the graph, graph-only does not touch the layout. ID CONTRACT (do not invent ids): node ids are "entity-<cgn_id>" (e.g. entity-a-com:COM-001); edge ids are the RAW canonical graph edge ids (edge-ctx-... / hindsight-...), exactly as listEdges/get_entity_graph return them — no extra prefixes; edge.source/target reference node ids. graph = { nodes: [{id, ref_id, type: "entity", label?, name?, entity_type?, properties?, style?}], edges: [{id, source, target, label?, edge_type?, ref_id?, source_ref_id?, target_ref_id?, properties?}] }. Use arrange_view for positions/layout — this tool is for data (name, diagram_type, graph content). Returns the updated view summary.',
      inputSchema: {
        view_id: z.string().min(1).describe('View id (uuid, with or without the "view:" prefix) as listed by list_context_artifacts kind=view'),
        name: z.string().min(1).optional().describe('New view name'),
        description: z.string().optional().describe('New view description (shown in list_context_artifacts kind=view to aid selection); pass empty string to clear'),
        diagram_type: z.enum(['flowchart', 'sequenceDiagram', 'erDiagram', 'classDiagram', 'stateDiagram', 'timeline']).optional().describe('New diagram type'),
        group_id: z.string().optional().describe('Move the view to another view group — vg:<uuid> from list_view_groups (same scope); use update_view_group to rename groups, never to move views'),
        graph: z.object({
          nodes: z.array(z.object({ id: z.string().min(1), ref_id: z.string().optional(), type: z.string().optional(), label: z.string().optional(), name: z.string().optional(), entity_type: z.string().optional(), properties: z.record(z.any()).optional(), style: z.record(z.any()).optional() }).passthrough()).max(1000),
          edges: z.array(z.object({ id: z.string().min(1), source: z.string().min(1), target: z.string().min(1), label: z.string().optional(), edge_type: z.string().optional(), ref_id: z.string().optional(), source_ref_id: z.string().optional(), target_ref_id: z.string().optional(), type: z.string().optional(), properties: z.record(z.any()).optional(), style: z.record(z.any()).optional() }).passthrough()).max(5000),
        }).optional().describe('Replacement graph content. Node ids must be entity-<cgn_id>; edge ids must be raw canonical edge ids; edge.source/target must be node ids present in nodes.'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ view_id, name, description, diagram_type, group_id, graph, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const id = String(view_id).replace(/^view:/, '');
      const existing = getView(db, id);
      if (!existing.success || !existing.data || existing.data.view_bank_id !== scope.bank_id || existing.data.view_server_id !== scope.server_id) {
        return errorResult(`View not found in scope: ${view_id}`);
      }
      const updates = {};
      if (name !== undefined) updates.view_name = name;
      if (description !== undefined) updates.view_description = description.trim() || null;
      if (diagram_type !== undefined) updates.view_diagram_type = diagram_type;
      if (group_id !== undefined) {
        const gid = String(group_id).replace(/^vg:/, '');
        const groupR = getViewGroup(db, gid);
        const group = groupR?.data ?? groupR;
        if (!group || group.vgrp_bank_id !== scope.bank_id || group.vgrp_server_id !== scope.server_id) {
          return errorResult(`View group not found in scope: ${group_id} (list_view_groups for ids)`);
        }
        updates.view_group_id = gid;
      }
      if (graph !== undefined) {
        const nodeIds = new Set((graph.nodes ?? []).map((n) => n.id));
        for (const e of graph.edges ?? []) {
          if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) {
            return errorResult(`Edge ${e.id} references a node not in graph.nodes (${e.source} -> ${e.target})`);
          }
        }
        updates.view_graph = graph;
      }
      if (Object.keys(updates).length === 0) return errorResult('No fields to update (supply name, description, diagram_type, group_id, or graph)');
      const result = updateView(db, id, updates);
      if (result === null) return errorResult(`View not found: ${view_id}`);
      const refreshed = getView(db, id);
      const v = refreshed.data;
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'updated',
          view: {
            id: `view:${v.view_id}`,
            name: v.view_name,
            description: v.view_description ?? null,
            diagram_type: v.view_diagram_type,
            nodes: v.view_graph?.nodes?.length ?? 0,
            edges: v.view_graph?.edges?.length ?? 0,
          },
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'arrange_view',
    {
      description: 'COST 0-1 · local write · ms-seconds. Arrange an existing view ATOMICALLY (one update commits positions and/or viewport together; other fields untouched). Get the view id via list_context_artifacts kind=view. MODES: (a) mode="auto" runs server-side ELK layout over the view graph and writes computed positions — knobs: algorithm (layered|stress|mrtree|radial|force, default layered), direction (DOWN|UP|LEFT|RIGHT, default DOWN), node_spacing (default 40), layer_spacing (default 60), edge_routing (ORTHOGONAL|POLYLINE|SPLINES, default ORTHOGONAL); (b) mode="manual" with positions = { "<node-id>": {x, y} } — node ids are entity-<cgn_id>; MERGES into existing positions by default (only listed nodes move; unlisted keep their saved positions); pass replace=true to make positions the COMPLETE set (unlisted nodes lose their saved position and fall back to the UI grid); (c) mode="viewport" with viewport = {x, y, zoom} moves the camera only. positions keys must be node ids present in the view graph — unknown keys are rejected. Returns the written positions/viewport and counts.',
      inputSchema: {
        view_id: z.string().min(1).describe('View id (uuid, with or without "view:" prefix)'),
        mode: z.enum(['auto', 'manual', 'viewport']).describe('auto = server ELK relayout; manual = write given positions; viewport = set camera only'),
        positions: z.record(z.string(), z.object({ x: z.number(), y: z.number() })).optional().describe('mode=manual only: map of node id (entity-<cgn_id>) -> {x, y}. Merged into saved positions unless replace=true'),
        replace: z.boolean().optional().describe('mode=manual only: true = positions is the complete set (unlisted nodes lose saved positions)'),
        viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number().positive() }).optional().describe('Camera {x, y, zoom}; may be combined with mode=auto or manual to commit camera + positions atomically'),
        algorithm: z.enum(['layered', 'stress', 'mrtree', 'radial', 'force']).optional().describe('mode=auto only (default layered)'),
        direction: z.enum(['DOWN', 'UP', 'LEFT', 'RIGHT']).optional().describe('mode=auto only (default DOWN)'),
        node_spacing: z.number().positive().optional().describe('mode=auto only (default 40)'),
        layer_spacing: z.number().positive().optional().describe('mode=auto only, layered only (default 60)'),
        edge_routing: z.enum(['ORTHOGONAL', 'POLYLINE', 'SPLINES']).optional().describe('mode=auto only, layered only (default ORTHOGONAL)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ view_id, mode, positions, replace, viewport, algorithm, direction, node_spacing, layer_spacing, edge_routing, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const id = String(view_id).replace(/^view:/, '');
      const existing = getView(db, id);
      if (!existing.success || !existing.data || existing.data.view_bank_id !== scope.bank_id || existing.data.view_server_id !== scope.server_id) {
        return errorResult(`View not found in scope: ${view_id}`);
      }
      const view = existing.data;
      const graph = view.view_graph ?? { nodes: [], edges: [] };
      const layout = view.view_layout ?? { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } };

      let nextPositions;
      if (mode === 'auto') {
        nextPositions = await computeViewLayout(graph, { algorithm, direction, node_spacing, layer_spacing, edge_routing });
      } else if (mode === 'manual') {
        if (!positions || Object.keys(positions).length === 0) return errorResult('mode=manual requires a non-empty positions map');
        const nodeIds = new Set((graph.nodes ?? []).map((n) => n.id));
        for (const key of Object.keys(positions)) {
          if (!nodeIds.has(key)) return errorResult(`positions key "${key}" is not a node in this view (node ids are entity-<cgn_id>)`);
        }
        nextPositions = replace ? { ...positions } : { ...(layout.positions ?? {}), ...positions };
      } else {
        nextPositions = layout.positions ?? {};
      }

      const nextLayout = {
        ...layout,
        positions: nextPositions,
        viewport: viewport ?? layout.viewport ?? { x: 0, y: 0, zoom: 1 },
      };
      const result = updateView(db, id, { view_layout: nextLayout });
      if (result === null) return errorResult(`View not found: ${view_id}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'arranged',
          view: { id: `view:${id}`, name: view.view_name },
          mode,
          positions_written: Object.keys(nextPositions).length,
          viewport: nextLayout.viewport,
        }, null, 2) }],
      };
    },
  );

  const groupJson = (g) => ({
    id: `vg:${g.vgrp_id}`, name: g.vgrp_name,
    ...(g.vgrp_description ? { description: g.vgrp_description } : {}),
    created_at: g.vgrp_created_at, updated_at: g.vgrp_updated_at,
  });
  const loadGroupInScope = (scope, group_id) => {
    const gid = String(group_id).replace(/^vg:/, '');
    const groupR = getViewGroup(db, gid);
    const group = groupR?.data ?? groupR;
    if (!group || group.vgrp_bank_id !== scope.bank_id || group.vgrp_server_id !== scope.server_id) {
      return { error: `View group not found in scope: ${group_id}` };
    }
    return { group };
  };

  server.registerTool(
    'list_view_groups',
    {
      description: 'COST 0 · local read · ms. List view groups in the resolved scope (the sections views are organized into on the views page). Every scope has a default "Views WIP" group that absorbs new views; id form is vg:<uuid> — pass it as group_id to save_view / update_view or as group_id to save_view_group / update_view_group / delete_view_group.',
      inputSchema: {
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const groupsR = listViewGroupsByBank(db, { server_id: scope.server_id, bank_id: scope.bank_id });
      const groups = Array.isArray(groupsR) ? groupsR : (groupsR?.data ?? []);
      return {
        content: [{ type: 'text', text: JSON.stringify({
          count: groups.length, server_id: scope.server_id, bank_id: scope.bank_id,
          view_groups: groups.map(groupJson),
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'save_view_group',
    {
      description: 'COST 0 · local write · ms. Create a view group in the resolved scope — a named section for organizing views (same role as workspaces for research). Optional description (shown next to the group, like workspace descriptions). Returns the new group id (vg:<uuid>) — pass it as group_id to save_view / update_view to file views under it.',
      inputSchema: {
        name: z.string().min(1).describe('Group name'),
        description: z.string().optional().describe('Optional short description shown alongside the group (same role as workspace descriptions); pass empty string to clear on update_view_group'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ name, description, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const createdR = createViewGroup(db, {
        server_id: scope.server_id,
        bank_id: scope.bank_id,
        name: name.trim(),
        description: description?.trim() || null,
      });
      if (!createdR?.success) return errorResult(createdR?.error || 'createViewGroup failed');
      const id = createdR.data;
      const fetchedR = getViewGroup(db, id);
      const created = fetchedR?.data ?? fetchedR;
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'created', view_group: groupJson(created),
          server_id: scope.server_id, bank_id: scope.bank_id,
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'update_view_group',
    {
      description: 'COST 0 · local write · ms. Patch a view group in the resolved scope (id vg:<uuid> from list_view_groups): rename it and/or set its description. PARTIAL update — only supplied fields are written; pass description: "" to clear. To move a VIEW between groups use update_view group_id, not this tool. The group must exist in the resolved scope.',
      inputSchema: {
        group_id: z.string().min(1).describe('View group id (vg:<uuid> from list_view_groups, with or without the "vg:" prefix)'),
        name: z.string().min(1).optional().describe('New group name'),
        description: z.string().optional().describe('New group description; pass empty string to clear'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ group_id, name, description, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const { group, error } = loadGroupInScope(scope, group_id);
      if (error) return errorResult(error);
      const updates = {};
      if (name !== undefined) updates.vgrp_name = name.trim();
      if (description !== undefined) updates.vgrp_description = description.trim() || null;
      if (Object.keys(updates).length === 0) return errorResult('No fields to update (supply name and/or description)');
      const result = updateViewGroup(db, group.vgrp_id, updates);
      if (result === null) return errorResult(`View group not found: ${group_id}`);
      const refreshedR = getViewGroup(db, group.vgrp_id);
      const refreshed = refreshedR?.data ?? refreshedR;
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'updated', view_group: groupJson(refreshed),
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'delete_view_group',
    {
      description: 'COST 0 · local write · ms. Permanently delete a view group in the resolved scope (id vg:<uuid> from list_view_groups) and CASCADE-DELETE every view in it (views.view_group_id ON DELETE CASCADE — same convention as deleting a workspace) along with their snapshots. This is irreversible: the views are gone, not re-filed. Requires confirm: true; without it the call is rejected and nothing is deleted. To keep the views, move them first via update_view group_id.',
      inputSchema: {
        group_id: z.string().min(1).describe('View group id (vg:<uuid> from list_view_groups, with or without the "vg:" prefix)'),
        confirm: z.boolean().optional().describe('Must be true to actually delete — guard against accidental cascade'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ group_id, confirm, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const { group, error } = loadGroupInScope(scope, group_id);
      if (error) return errorResult(error);
      if (confirm !== true) return errorResult('Deleting a view group cascade-deletes its views. Pass confirm: true to proceed.');
      const deleted = deleteViewGroup(db, group.vgrp_id);
      if (!deleted) return errorResult(`View group not found: ${group_id}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'deleted', view_group: { id: `vg:${group.vgrp_id}`, name: group.vgrp_name },
          note: 'All views in this group were cascade-deleted with it.',
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'delete_view',
    {
      description: 'COST 0 · local write · ms. Permanently delete ONE view in the resolved scope (id view:<uuid> from list_context_artifacts kind=view, with or without the "view:" prefix) and cascade-delete its timeline snapshots. This is irreversible and removes it from its view group. Requires confirm: true; without it the call is rejected and nothing is deleted. To delete a whole group at once use delete_view_group.',
      inputSchema: {
        view_id: z.string().min(1).describe('View id (view:<uuid> from list_context_artifacts kind=view, with or without the "view:" prefix)'),
        confirm: z.boolean().optional().describe('Must be true to actually delete — guard against accidental loss'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ view_id, confirm, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const id = String(view_id).replace(/^view:/, '');
      const existing = getView(db, id);
      const view = existing?.data ?? existing;
      if (!view || view.view_bank_id !== scope.bank_id || view.view_server_id !== scope.server_id) {
        return errorResult(`View not found in scope: ${view_id}`);
      }
      if (confirm !== true) return errorResult('Deleting a view is permanent (its timeline snapshots are cascade-deleted). Pass confirm: true to proceed.');
      const deleted = deleteView(db, id);
      if (!deleted) return errorResult(`View not found: ${view_id}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'deleted', view: { id: `view:${id}`, name: view.view_name },
          note: 'Timeline snapshots were cascade-deleted with the view.',
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'add_curated_section',
    {
      description: 'COST 0 · local write · ms. Append a section to an existing curated page (created by save_curated_page; list via list_context_artifacts kind=curated_page). kind one of narrative|table|diagram|graph (graph max 1 per page — adding a graph replaces the existing one). payload is the section content exactly as returned by ask (for narrative: {narrative_name, narrative, evidence?}; evidence is caller-curated memory ids and is excluded from the content hash). The server stamps a deterministic id <kind><index>-<hash8> (same scheme as ask section ids) and rewrites the stored envelope in one update; returns the new section id and per-kind counts. Use delete_curated_section to remove sections by id.',
      inputSchema: {
        page_id: z.string().min(1).describe('Curated page id — the rstep:<id> form returned by save_curated_page / list_context_artifacts kind=curated_page'),
        kind: z.enum(['narrative', 'table', 'diagram', 'graph']).describe('Section kind'),
        payload: z.record(z.any()).describe('Section content (ask section shape); may include evidence: string[] of memory ids'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ page_id, kind, payload, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const stepId = parseInt(String(page_id).replace(/^rstep:/, ''), 10);
      if (!Number.isInteger(stepId)) return errorResult(`Malformed page id: ${page_id} (expected rstep:<id>)`);
      const stepRes = getStep(db, stepId);
      if (!stepRes.success || !stepRes.data || stepRes.data.rstep_action_type !== 'curated_page') {
        return errorResult(`Curated page not found: ${page_id}`);
      }
      const sessionRes = getSession(db, stepRes.data.rs_id);
      if (!sessionRes.success || !sessionRes.data ||
        (sessionRes.data.rs_server_id != null && String(sessionRes.data.rs_server_id) !== String(scope.server_id)) ||
        String(sessionRes.data.rs_bank_id) !== scope.bank_id) {
        return errorResult(`Page ${page_id} does not belong to the resolved scope`);
      }
      const envelope = normalizeEnvelopeForApi(stepRes.data.rstep_envelope ?? { narratives: [], tables: [], diagrams: [], graph: { name: '', nodes: [], edges: [] } });
      const listKey = { narrative: 'narratives', table: 'tables', diagram: 'diagrams', graph: 'graph' }[kind];
      // normalizeEnvelopeForApi stamps missing ids with random uuids and
      // indexEnvelopeSections PRESERVES existing ids — so strip all ids first to
      // force deterministic <kind><index>-<hash8> ids before matching/appending.
      {
        const strip = (list) => (list ?? []).map((s) => { const { id: _id, ...rest } = s ?? {}; return rest; });
        envelope.narratives = strip(envelope.narratives);
        envelope.tables = strip(envelope.tables);
        envelope.diagrams = strip(envelope.diagrams);
        if (envelope.graph) { const { id: _id, ...grest } = envelope.graph; envelope.graph = grest; }
        Object.assign(envelope, indexEnvelopeSections(envelope).envelope);
      }
      const { id: _ignored, ...rest } = payload ?? {};
      let newSectionId;
      if (kind === 'graph') {
        newSectionId = makeSectionId('graph', 0, rest);
        envelope.graph = { ...rest, id: newSectionId };
      } else {
        const list = [...(envelope[listKey] ?? [])];
        list.push({ ...rest, id: makeSectionId(kind, list.length, rest) });
        envelope[listKey] = list;
        const reindexed = indexEnvelopeSections(envelope);
        Object.assign(envelope, reindexed.envelope);
        const lastIdx = (envelope[listKey] ?? []).length - 1;
        newSectionId = envelope[listKey][lastIdx]?.id;
      }
      const ok = updateCuratedPage(db, stepId, { rstep_envelope: envelope });
      if (!ok.success) return errorResult(ok.error || 'update failed');
      const counts = { narrative: envelope.narratives?.length ?? 0, table: envelope.tables?.length ?? 0, diagram: envelope.diagrams?.length ?? 0, graph: envelope.graph ? 1 : 0 };
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'added',
          page: { id: `rstep:${stepId}`, title: stepRes.data.rstep_intent_text },
          section: { id: newSectionId, kind },
          counts,
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'delete_curated_section',
    {
      description: 'COST 0 · local write · ms. Remove a section from a curated page by its deterministic section id (as listed in ask results / returned by add_curated_section, e.g. "n0-9f2c1a7b"; kind prefix n= narrative, t=table, d=diagram, g=graph). The envelope is rewritten in one update; ids of remaining sections are re-stamped to keep <kind><index>-<hash8> consistent. Unknown ids are rejected. Returns remaining per-kind counts.',
      inputSchema: {
        page_id: z.string().min(1).describe('Curated page id (rstep:<id>)'),
        section_id: z.string().min(1).describe('Section id to remove, e.g. "n0-9f2c1a7b"'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ page_id, section_id, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const stepId = parseInt(String(page_id).replace(/^rstep:/, ''), 10);
      if (!Number.isInteger(stepId)) return errorResult(`Malformed page id: ${page_id} (expected rstep:<id>)`);
      const stepRes = getStep(db, stepId);
      if (!stepRes.success || !stepRes.data || stepRes.data.rstep_action_type !== 'curated_page') {
        return errorResult(`Curated page not found: ${page_id}`);
      }
      const sessionRes = getSession(db, stepRes.data.rs_id);
      if (!sessionRes.success || !sessionRes.data ||
        (sessionRes.data.rs_server_id != null && String(sessionRes.data.rs_server_id) !== String(scope.server_id)) ||
        String(sessionRes.data.rs_bank_id) !== scope.bank_id) {
        return errorResult(`Page ${page_id} does not belong to the resolved scope`);
      }
      const envelope = normalizeEnvelopeForApi(stepRes.data.rstep_envelope ?? { narratives: [], tables: [], diagrams: [], graph: { name: '', nodes: [], edges: [] } });
      const m = String(section_id).match(/^([ntdg])\d+-[a-f0-9]{8}$/);
      if (!m) return errorResult(`Malformed section id: ${section_id}`);
      const kind = { n: 'narrative', t: 'table', d: 'diagram', g: 'graph' }[m[1]];
      const listKey = { narrative: 'narratives', table: 'tables', diagram: 'diagrams', graph: 'graph' }[kind];
      // normalizeEnvelopeForApi stamps missing ids with random uuids and
      // indexEnvelopeSections PRESERVES existing ids — so strip all ids first to
      // force deterministic <kind><index>-<hash8> ids before matching.
      const stripId = (s) => { const { id: _id, ...rest } = s ?? {}; return rest; };
      const stripIds = (list) => (list ?? []).map(stripId);
      envelope.narratives = stripIds(envelope.narratives);
      envelope.tables = stripIds(envelope.tables);
      envelope.diagrams = stripIds(envelope.diagrams);
      if (envelope.graph) envelope.graph = stripId(envelope.graph);
      Object.assign(envelope, indexEnvelopeSections(envelope).envelope);
      if (kind === 'graph') {
        if (envelope.graph?.id !== section_id) return errorResult(`Section ${section_id} does not match this page's graph section (${envelope.graph?.id ?? 'none'})`);
        envelope.graph = { name: '', nodes: [], edges: [] };
      } else {
        const idx = (envelope[listKey] ?? []).findIndex((s) => s?.id === section_id);
        if (idx === -1) return errorResult(`Section ${section_id} not found in page ${page_id}`);
        envelope[listKey].splice(idx, 1);
      }
      // Re-stamp deterministic ids after removal so remaining sections keep
      // contiguous <kind><index>-<hash8> ids (n0, n1, ... — not n1, n2, ...).
      Object.assign(envelope, indexEnvelopeSections({ ...envelope, narratives: stripIds(envelope.narratives), tables: stripIds(envelope.tables), diagrams: stripIds(envelope.diagrams), graph: envelope.graph?.nodes?.length ? stripId(envelope.graph) : envelope.graph }).envelope);
      const ok = updateCuratedPage(db, stepId, { rstep_envelope: envelope });
      if (!ok.success) return errorResult(ok.error || 'update failed');
      const counts = { narrative: envelope.narratives?.length ?? 0, table: envelope.tables?.length ?? 0, diagram: envelope.diagrams?.length ?? 0, graph: envelope.graph?.nodes?.length ? 1 : 0 };
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'deleted',
          page: { id: `rstep:${stepId}` },
          removed: section_id,
          counts,
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'save_curated_page',
    {
      description: 'COST 0 · local write · ms. Save selected sections from a previous ask result as a curated page in a research session. Stateless: pass the section refs AND their payloads exactly as returned by ask (sections carry deterministic ids <kind><index>-<hash8>; the content hash is re-verified server-side, so tampered content is rejected — the evidence array is excluded from the hash and may be set to the memory ids you actually used, e.g. a subset of the ask memories array for shallow results). The assembled envelope subset is normalized through the canonical UnifiedEnvelope path and stored verbatim in rstep_envelope — evidence rides along untouched, so the saved page is a valid traceable envelope. The step created_at serves as the effective queried_at for staleness checks against synthesis updated_at. Sections with kind narrative/table/diagram/graph are accepted.',
      inputSchema: {
        session_id: z.number().int().describe('Research session id to save the page into'),
        title: z.string().min(1).describe('Curated page title'),
        description: z.string().optional().describe('Optional short description shown alongside the page in list_context_artifacts kind=curated_page — helps pick the right page (same role as mental-model descriptions)'),
        sections: z.array(z.object({
          id: z.string().min(1).describe('Section id from the ask result sections index, e.g. "n0-9f2c1a7b"'),
          payload: z.record(z.any()).describe('The full section object exactly as returned by ask (id included; hash is verified without it)'),
        })).min(1).max(50).describe('Sections to include, in page order'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ session_id, title, description, sections, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);

      const sessionCheck = getSession(db, session_id);
      if (!sessionCheck.success || !sessionCheck.data) return errorResult(`Research session not found: ${session_id}`);
      const session = sessionCheck.data;
      if ((session.rs_server_id != null && String(session.rs_server_id) !== String(scope.server_id)) || String(session.rs_bank_id) !== scope.bank_id) {
        return errorResult(`Session ${session_id} does not belong to the resolved scope (server_id=${scope.server_id}, bank_id=${scope.bank_id})`);
      }

      // Verify each section ref against its payload, then bucket by kind.
      const narratives = [];
      const tables = [];
      const diagrams = [];
      let graph = null;
      for (const s of sections) {
        const kind = s.id?.match(/^([ntdg])\d+-/i)?.[1]?.toLowerCase();
        const kindName = { n: 'narrative', t: 'table', d: 'diagram', g: 'graph' }[kind];
        if (!kindName) return errorResult(`Malformed section id: ${s.id}`);
        const check = verifySectionId(s.id, kindName === 'graph' ? 'graph' : kindName, s.payload);
        if (!check.ok) return errorResult(`Section ${s.id}: ${check.reason}`);
        const { id: _id, ...payload } = s.payload ?? {};
        if (kindName === 'narrative') narratives.push(payload);
        else if (kindName === 'table') tables.push(payload);
        else if (kindName === 'diagram') diagrams.push(payload);
        else graph = payload;
      }

      // Normalize through the canonical envelope path so the stored page is
      // exactly what the UI expects — no MCP-specific metadata is persisted.
      const envelope = toEnvelope({
        narratives,
        graph: graph ?? { nodes: [], edges: [] },
        tables,
        diagrams,
      });

      // Write page + envelope in one transaction: a crash between the two
      // statements must not leave an empty curated_page behind.
      let stepId = null;
      try {
        db.exec('BEGIN IMMEDIATE');
        const created = createSessionPage(db, session_id, title.trim(), description?.trim() || null);
        if (!created.success) throw new Error(created.error || 'createSessionPage failed');
        stepId = created.data;
        const updated = updateCuratedPage(db, stepId, { rstep_envelope: envelope });
        if (!updated.success) throw new Error(updated.error || 'updateCuratedPage failed');
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        return errorResult(err.message || 'transaction failed');
      }

      const step = getStep(db, stepId);
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: 'created',
          curated_page: { id: `rstep:${stepId}`, session_id, title: title.trim(), ...(description?.trim() ? { description: description.trim() } : {}), sections: sections.length, created_at: step?.data?.rstep_created_at ?? null },
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'get_memory',
    {
      description: 'COST 0 · storage GET, no LLM · ms-s. LADDER 5 — fetch ONE raw memory by id (from an evidence array on graph edges, envelopes, or ask results) to the actual fact text. detail=summary (default) = id/type/text/metadata; detail=full adds chunk_id/document_id/source_memory_ids to trace to the source chunk.',
      inputSchema: {
        memory_id: z.string().min(1).describe('Memory id — bare UUID (from an evidence array or query result)'),
        detail: z.enum(['summary', 'full']).optional().describe('summary = id/type/text (default); full = + chunk_id, document_id, source_memory_ids'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ memory_id, detail, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const result = await getMemory(scope.server_id, scope.bank_id, memory_id);
      if (!result.success) {
        return errorResult(result.notFound
          ? `Memory not found: ${memory_id} (it may be a mental-model ext_id — use get_context_artifact with kind=synthesis ids from list_context_artifacts, or resolve_memory_evidence for the full evidence chain)`
          : (result.error || 'get_memory failed'));
      }
      const m = result.memory ?? {};
      const item = detail === 'full'
        ? m
        : { id: m.id, type: m.type, text: m.text, metadata: m.metadata ?? null };
      return {
        content: [{ type: 'text', text: JSON.stringify({ server_id: scope.server_id, bank_id: scope.bank_id, memory: item }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'get_chunk',
    {
      description: 'COST 0 · storage GET, no LLM · ms-s. Fetch ONE source document chunk by id (from get_memory detail=full or resolve_memory_evidence) — the original ingested text a memory was extracted from.',
      inputSchema: {
        chunk_id: z.string().min(1).describe('Chunk id (from get_memory detail=full, or resolve_memory_evidence output)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server) — note: chunks are server-scoped, bank not required'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank; unused by the chunks endpoint but accepted for scope consistency)'),
      },
    },
    async ({ chunk_id, server_id }) => {
      const scope = resolveMcpScope(db, { server_id });
      if (!scope.ok) return errorResult(scope.error);
      const result = await getChunk(scope.server_id, chunk_id);
      if (!result.success) return errorResult(result.error || 'get_chunk failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({ server_id: scope.server_id, chunk: result.chunk }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'resolve_memory_evidence',
    {
      description: 'COST 0 · storage GET, no LLM · ms-s. LADDER 5b — resolve a LIST of memory ids (from evidence arrays on edges, envelopes, or ask results) into source documents/chunks — the grounded path from any claim to raw ingested text (observations expand to source memories, mental-model ids via based_on). BOUND THE OUTPUT: max_memory_ids caps input ids (default 10); include_chunks=false (default) omits chunk text to keep payloads small.',
      inputSchema: {
        memory_ids: z.array(z.string().min(1)).min(1).max(50).describe('Memory ids — bare UUIDs from evidence arrays or query results. Mental-model ext_ids also accepted.'),
        max_memory_ids: z.number().int().min(1).max(50).optional().describe('Cap on ids actually resolved (default 10; extras are reported as truncated)'),
        include_chunks: z.boolean().optional().describe('Include full chunk_text in the rollup (default false = ids/indexes only, much smaller payload)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ memory_ids, max_memory_ids, include_chunks, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const cap = max_memory_ids ?? 10;
      const truncated = memory_ids.length > cap ? memory_ids.length - cap : 0;
      const ids = memory_ids.slice(0, cap);
      const result = await resolveMemoryEvidence(scope.server_id, scope.bank_id, ids);
      if (!result.success) return errorResult(result.error || 'resolve_memory_evidence failed');
      const errs = result.errors ?? [];
      if (errs.length > 0 && errs.length >= ids.length) {
        return errorResult(`All ${ids.length} memory id(s) failed to resolve: ${errs.join('; ')}`);
      }
      const rollup = result.rollup ?? {};
      const documents = (rollup.documents ?? []).map((doc) => ({
        ...doc,
        chunks: (doc.chunks ?? []).map((c) => (include_chunks ? c : {
          chunk_id: c.chunk_id,
          chunk_index: c.chunk_index,
          memory_ids: c.memory_ids,
          memory_types: c.memory_types,
          queried_memory_ids: c.queried_memory_ids,
        })),
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify({
          server_id: scope.server_id,
          bank_id: scope.bank_id,
          resolved_count: ids.length,
          truncated_count: truncated,
          document_count: rollup.document_count ?? documents.length,
          evidence: result.evidence ?? [],
          documents,
          errors: result.errors ?? [],
        }, null, 2) }],
      };
    },
  );

  server.registerResource(
    'aql-grammar',
    'aql://grammar',
    { title: 'AQL grammar', mimeType: 'text/plain', description: 'Compact reference for AQL — the bespoke query language of this architxt server — used by the ask tool.' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: AQL_GRAMMAR_TEXT }] }),
  );

  server.registerResource(
    'unified-envelope',
    'architxt://envelope',
    { title: 'UnifiedEnvelope schema', mimeType: 'text/plain', description: 'Output shape of the ask tool and mental models: narratives, graph, tables, diagrams, and how evidence IDs trace back to source memories.' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: ENVELOPE_SCHEMA_TEXT }] }),
  );

  server.registerResource(
    'answer-workflow',
    'architxt://workflow',
    { title: 'Answer workflow', mimeType: 'text/plain', description: 'The cost-aware answer ladder: COST-0 local reads and storage GETs first, an exit decision, then at most one targeted ask (shallow before deep), and ask the user before any deeper analysis.' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: WORKFLOW_TEXT }] }),
  );

  // Per-type Mermaid syntax resources. Each body is the shared prompt fragment
  // (output-format-diagram-<type>.md) loaded verbatim at read time — the same
  // text the LLM is prompted with, so the two surfaces cannot drift apart.
  server.registerResource(
    'mermaid-syntax-index',
    'architxt://mermaid',
    { title: 'Mermaid syntax index', mimeType: 'text/plain', description: 'Index of per-diagram-type Mermaid syntax resources (architxt://mermaid/<type>). Read one when authoring or validating a diagram of that type via #diagram-type.' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: MERMAID_SYNTAX_INDEX_TEXT }] }),
  );
  for (const type of Object.keys(DIAGRAM_TYPE_TO_FRAGMENT)) {
    server.registerResource(
      `mermaid-syntax-${type}`,
      `architxt://mermaid/${type}`,
      { title: `Mermaid syntax: ${type}`, mimeType: 'text/markdown', description: `Full syntax rules for Mermaid "${type}" diagrams — identical to the prompt fragment the LLM is given when #diagram-type ${type} is requested.` },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: getMermaidSyntaxText(type) }] }),
    );
  }

  return server;
}

/**
 * Manage surface (POST /mcp/manage): instance administration. Deliberately
 * separate from the query surface so a query-only client never sees these
 * tools in its tools/list.
 */
export function createManageMcpServer() {
  const server = buildServer([
    'Instance administration for architxt — health and ingested-source inventory.',
    'Answering questions (context graph, stored context, evidence, ask) lives on the SEPARATE POST /mcp endpoint — do not look for query tools here.',
  ].join('\n'));

  server.registerTool(
    'health',
    {
      description: 'COST 0 · local read · ms. Server health status + current timestamp. Use first to confirm the MCP endpoint is reachable.',
      inputSchema: {},
    },
    async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }),
        },
      ],
    }),
  );

  server.registerTool(
    'list_documents',
    {
      description: 'COST 0 · local read · ms. List documents ingested into architxt, newest first, optionally filtered by status — what source material exists. Document content is read in the architxt UI, not over MCP.',
      inputSchema: {
        status: z.string().optional().describe('Filter by document status (e.g. "processed", "pending")'),
        limit: z.number().int().min(1).max(500).optional().describe('Max rows to return (default 100)'),
        offset: z.number().int().min(0).optional().describe('Rows to skip (default 0)'),
      },
    },
    async ({ status, limit, offset }) => {
      const result = listDocuments(db, { status, limit: limit ?? 100, offset: offset ?? 0 });
      const rows = result?.data ?? result ?? [];
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: rows.length, documents: rows }, null, 2) }],
      };
    },
  );

  return server;
}

/**
 * Stateless request handlers (2026-07-28 spec). A fresh server instance is
 * created per request; application state travels as explicit tool arguments.
 *  - mcpHandler        → POST /mcp         (query surface)
 *  - mcpManageHandler  → POST /mcp/manage  (manage surface)
 */
export const mcpHandler = createMcpHandler(createQueryMcpServer, {
  legacy: 'reject',
  onerror: (error) => logger.error('MCP handler error', { error: error.message }),
});

export const mcpManageHandler = createMcpHandler(createManageMcpServer, {
  legacy: 'reject',
  onerror: (error) => logger.error('MCP manage handler error', { error: error.message }),
});
