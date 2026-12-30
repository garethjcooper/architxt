import { z } from 'zod';
import { db } from '../../db/connection.js';
import { errorResult, resolveLocalEntities, matchNodesByTokens, matchEdgesByTokens, findPathsInGraph, trimNodeProps, trimEdgeProps, enrichModelRefs } from '../helpers.js';
import { listNodes, listEdges } from '../../db/crud/contextual-graph.js';
import { listEntityTypes } from '../../db/crud/entity-types.js';
import { resolveMcpScope } from '../scope.js';

export function registerGraphTools(server) {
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
}
