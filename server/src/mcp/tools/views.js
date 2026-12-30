import { z } from 'zod';
import { randomUUID } from 'crypto';
import { db } from '../../db/connection.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('mcp');
import { errorResult } from '../helpers.js';
import { listNodes, listEdges } from '../../db/crud/contextual-graph.js';
import { getView, createView, updateView, deleteView } from '../../db/crud/views.js';
import { listViewGroupsByBank, getViewGroup, createViewGroup, updateViewGroup, deleteViewGroup, ensureDefaultViewGroup } from '../../db/crud/view-groups.js';
import { computeViewLayout } from '../../services/views/layout.js';
import { resolveMcpScope } from '../scope.js';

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

export function registerViewTools(server) {
  server.registerTool(
    'save_view',
    {
      description: 'COST 0 · local write · ms. Create a view (views-page item) from canonical graph references — no evidence needed, the view stores references to the contextual graph, not content. Resolve node ids FIRST with search_entities (names/labels → canonical node ids, cgn_id); get_entity_graph/find_paths give canonical edge ids (cge_id) and from/to endpoints. Pass BARE canonical ids; the server derives view-local ids and prefixes internally. Nodes: [{ ref_id: "<cgn_id>", name?, label?, entity_type? }]. Edges — three modes: (a) edges: "all" attaches every graph edge (contextual-graph sourced + hindsight skeleton) whose endpoints are both in nodes[] (induced subgraph; capped at 500 auto-attached, skipped count reported); (b) edges as a list — items may be { ref_id: "<cge_id>", source_ref_id, target_ref_id, type?, label? } (exact edge, from find_paths hop edge_id / get_entity_graph) OR endpoint-addressed { source_ref_id, target_ref_id, type?, label? } with no ref_id, in which case ALL graph edges matching that directed pair (optionally filtered by type) are attached — this is the shape of ask graph-section edges, so they drop straight in; pairs with no matching graph edge are reported as unresolved_edge_pairs, not silently dropped; (c) edges omitted = skeleton-only. EDGE PREFERENCE: prefer contextual-graph-sourced edges (from get_entity_graph detail="with_graph" / find_paths hops) — they carry real semantic meaning. Hindsight skeleton edges (id prefix hindsight-, provenance source="hindsight") are co-occurrence only, carry no semantics, and are auto-attached anyway for every included node pair (skeleton_edges_attached) — do not build the view around them. Every node/edge id must exist in the resolved scope — unknown ids are rejected, and both edge endpoints must be in nodes[]. diagram_type one of flowchart|sequenceDiagram|erDiagram|classDiagram|stateDiagram|timeline (default flowchart). Layout is optional; default empty positions + zeroed viewport. Returns the new view id (view:<uuid>) — also visible via list_context_artifacts kind=view.',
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
            source_ref_id: z.string().min(1).optional().describe('Canonical source node id (cgn_id). Required unless ref_id is given. Accepts `from` as an alias (ask graph-section edge shape).'),
            target_ref_id: z.string().min(1).optional().describe('Canonical target node id (cgn_id). Required unless ref_id is given. Accepts `to` as an alias (ask graph-section edge shape).'),
            from: z.string().min(1).optional().describe('Alias for source_ref_id — the ask graph-section edge field name, accepted so ask edges drop straight in.'),
            to: z.string().min(1).optional().describe('Alias for target_ref_id — the ask graph-section edge field name, accepted so ask edges drop straight in.'),
            type: z.string().optional().describe('Edge type (cge_type) — filters endpoint-addressed resolution to matching rows; also stored as edge_type'),
            label: z.string().optional().describe('Edge label'),
          }).transform((e) => ({
            ...e,
            source_ref_id: e.source_ref_id ?? e.from,
            target_ref_id: e.target_ref_id ?? e.to,
          })).refine((e) => e.ref_id || (e.source_ref_id && e.target_ref_id), { message: 'each edge item needs ref_id or both source_ref_id + target_ref_id (from/to accepted as aliases)' })).max(500).describe('Edges to include. ref_id = exact edge; source_ref_id+target_ref_id (or from/to aliases, + optional type) = attach all graph edges matching that directed pair (ask graph-section edges have this from/to shape and drop straight in). Both endpoint nodes must be in nodes[]'),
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
      // The default group is created on demand for the resolved (server, bank)
      // scope so fresh installs always have a real row — never a NULL group.
      const groupsR = listViewGroupsByBank(db, { server_id: scope.server_id, bank_id: scope.bank_id });
      const groups = Array.isArray(groupsR) ? groupsR : (groupsR?.data ?? []);
      let groupRow = groups.find((g) => g.vgrp_name === 'Views WIP') ?? null;
      if (!groupRow && groups.length === 0) {
        const ensured = ensureDefaultViewGroup(db, { server_id: scope.server_id, bank_id: scope.bank_id });
        groupRow = ensured?.data ?? null; // dbExec envelope: { success, data }
      } else if (!groupRow) {
        groupRow = groups[0];
      }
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
      description: 'COST 0 · local write · ms. Patch an existing view created by save_view (get ids via list_context_artifacts kind=view). PARTIAL update: only supplied fields are written — layout-only does not touch the graph, graph-only does not touch the layout. ID CONTRACT (do not invent ids): node ids are "entity-<cgn_id>" (e.g. entity-a-com:COM-001); edge ids are the RAW canonical graph edge ids (edge-ctx-... / hindsight-...), exactly as listEdges/get_entity_graph return them — no extra prefixes; edge.source/target reference node ids. graph = { nodes: [{id, ref_id, type: "entity", label?, name?, entity_type?, properties?, style?}], edges: [...] }. Canvas group nodes: a node with type: "group" (id "group-<uuid>", label = group title); membership is set via arrange_view positions parent, or atomically via group_view_nodes. Use arrange_view for positions/layout — this tool is for data (name, diagram_type, graph content, e.g. adding/renaming/removing group nodes). Returns the updated view summary.',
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
      description: 'COST 0-1 · local write · ms-seconds. Arrange an existing view ATOMICALLY (one update commits positions and/or viewport together; other fields untouched). Get the view id via list_context_artifacts kind=view. MODES: (a) mode="auto" runs server-side ELK layout over the view graph and writes computed positions — knobs: algorithm (layered|stress|mrtree|radial|force, default layered), direction (DOWN|UP|LEFT|RIGHT, default DOWN), node_spacing (default 40), layer_spacing (default 60), edge_routing (ORTHOGONAL|POLYLINE|SPLINES, default ORTHOGONAL). Auto layout PRESERVES canvas group membership (parent is kept on every node) and produces NON-OVERLAPPING node/group boxes by default — prefer mode="auto" whenever you need a clean arrange; bump node_spacing/layer_spacing (e.g. 60/80) if nodes still crowd; (b) mode="manual" with positions = { "<node-id>": {x, y, parent?} } — node ids are entity-<cgn_id> or group-<uuid>; parent files a node under a canvas group node (must be a group node in the same view), null/omitted = top level; MERGES into existing positions by default (only listed nodes move); pass replace=true to make positions the COMPLETE set (unlisted nodes lose their saved position AND their group parent and fall back to the UI grid) — when writing manual positions for grouped nodes, include parent so group membership survives; (c) mode="viewport" with viewport = {x, y, zoom} moves the camera only. positions keys must be node ids present in the view graph — unknown keys are rejected. Returns the written positions/viewport and counts. For guarded group creation/membership use group_view_nodes instead.',
      inputSchema: {
        view_id: z.string().min(1).describe('View id (uuid, with or without "view:" prefix)'),
        mode: z.enum(['auto', 'manual', 'viewport']).describe('auto = server ELK relayout; manual = write given positions; viewport = set camera only'),
        positions: z.record(z.string(), z.object({ x: z.number(), y: z.number(), parent: z.string().nullish() })).optional().describe('mode=manual only: map of node id (entity-<cgn_id> or group-<uuid>) -> {x, y, parent?}. parent = group node id to file the node under (canvas node group); null/omitted = top level. Merged into saved positions unless replace=true'),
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
        const groupIds = new Set((graph.nodes ?? []).filter((n) => n.type === 'group').map((n) => n.id));
        for (const [key, p] of Object.entries(positions)) {
          if (!nodeIds.has(key)) return errorResult(`positions key "${key}" is not a node in this view (node ids are entity-<cgn_id> or group-<uuid>)`);
          if (p.parent != null && !groupIds.has(p.parent)) return errorResult(`positions["${key}"].parent "${p.parent}" is not a group node in this view`);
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
    'group_view_nodes',
    {
      description: 'COST 0 · local write · ms. Atomically manage a canvas node group in a view (the dashed boxes grouping entity nodes on the views page). Get the view id via list_context_artifacts kind=view. MODES: (a) create + add: pass node_ids (entity-<cgn_id> ids present in the view, 1+); omit group_id to CREATE a new group node (id group-<uuid>, label from `label` or "Group N") and file all node_ids under it — one atomic update of graph + layout positions; (b) add to existing: pass the existing group_id (a group-<uuid> node in the view) to add node_ids to it; (c) remove: pass remove_from: group_id and node_ids to ungroup (parent cleared, positions kept absolute). Invariants enforced: node ids must exist in the view; group_id must be a type="group" node in the same view; group nodes themselves cannot be grouped (no nesting); positions of moved nodes are preserved (parent set/cleared only). To rename a group node use update_view graph, to set raw positions/parent by hand use arrange_view mode=manual. Returns the group id, label, member ids, and the written positions.',
      inputSchema: {
        view_id: z.string().min(1).describe('View id (uuid, with or without "view:" prefix)'),
        node_ids: z.array(z.string().min(1)).min(1).max(1000).describe('Entity node ids (entity-<cgn_id>) to group/ungroup — must be present in the view graph'),
        group_id: z.string().optional().describe('Existing group node id (group-<uuid>) to add node_ids to; omit to create a new group containing node_ids'),
        label: z.string().optional().describe('Label (title) for a NEWLY created group; ignored when group_id is given. Defaults to "Group <member count>"'),
        remove_from: z.string().optional().describe('Group node id (group-<uuid>) to REMOVE node_ids from (ungroup them); takes precedence over group_id creation'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ view_id, node_ids, group_id, label, remove_from, server_id, bank_id }) => {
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
      const nodes = graph.nodes ?? [];
      const nodeIdSet = new Set(nodes.map((n) => n.id));
      const groupById = new Map(nodes.filter((n) => n.type === 'group').map((n) => [n.id, n]));

      for (const nid of node_ids) {
        if (!nodeIdSet.has(nid)) return errorResult(`node_ids entry "${nid}" is not a node in this view`);
        if (groupById.has(nid)) return errorResult(`node_ids entry "${nid}" is itself a group node — groups cannot be nested`);
      }

      let targetGroupId;
      let nextNodes = nodes;
      let created = false;
      if (remove_from !== undefined) {
        const gid = String(remove_from).replace(/^group:/, '');
        const full = gid.startsWith('group-') ? gid : `group-${gid}`;
        if (!groupById.has(full)) return errorResult(`remove_from group "${remove_from}" is not a group node in this view`);
        targetGroupId = full;
      } else if (group_id !== undefined) {
        const gid = String(group_id).replace(/^group:/, '');
        const full = gid.startsWith('group-') ? gid : `group-${gid}`;
        if (!groupById.has(full)) return errorResult(`group_id "${group_id}" is not a group node in this view`);
        targetGroupId = full;
      } else {
        targetGroupId = `group-${randomUUID()}`;
        const groupLabel = label?.trim() || `Group ${node_ids.length}`;
        nextNodes = [...nodes, { id: targetGroupId, type: 'group', label: groupLabel, style: {} }];
        created = true;
      }

      // Position of the group box: bounding box of members when creating;
      // otherwise keep the group's existing position untouched.
      const nextPositions = { ...(layout.positions ?? {}) };
      if (created) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const nid of node_ids) {
          const p = nextPositions[nid] ?? { x: 0, y: 0 };
          minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x + 180); maxY = Math.max(maxY, p.y + 80);
        }
        if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 180; maxY = 80; }
        const pad = 24;
        nextPositions[targetGroupId] = { x: minX - pad, y: minY - pad, parent: null };
      }
      for (const nid of node_ids) {
        const p = nextPositions[nid] ?? { x: 0, y: 0 };
        nextPositions[nid] = remove_from !== undefined
          ? { x: p.x, y: p.y, parent: null }
          : { x: p.x, y: p.y, parent: targetGroupId };
      }

      const nextLayout = { ...layout, positions: nextPositions, viewport: layout.viewport ?? { x: 0, y: 0, zoom: 1 } };
      const result = updateView(db, id, { view_graph: { ...graph, nodes: nextNodes }, view_layout: nextLayout });
      if (result === null) return errorResult(`View not found: ${view_id}`);
      const members = nextNodes.filter((n) => nextPositions[n.id]?.parent === targetGroupId).map((n) => n.id);
      const groupNode = nextNodes.find((n) => n.id === targetGroupId);
      return {
        content: [{ type: 'text', text: JSON.stringify({
          status: created ? 'created' : (remove_from !== undefined ? 'ungrouped' : 'updated'),
          view: { id: `view:${id}`, name: view.view_name },
          group: { id: targetGroupId, label: groupNode?.label ?? null, members: members.length },
          node_ids,
          positions_written: Object.keys(nextPositions).length,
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
}
