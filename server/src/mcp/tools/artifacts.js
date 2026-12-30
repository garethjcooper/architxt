import { z } from 'zod';
import { CONTEXTUAL_GRAPH_TEMPLATES } from '../../db/ensure-schema.js';
import { db } from '../../db/connection.js';
import { listMentalModels as listLocalMentalModels } from '../../db/crud/mental-models.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('mcp');
import { errorResult, matchNodesByTokens } from '../helpers.js';
import { listEdges } from '../../db/crud/contextual-graph.js';
import { getMentalModel } from '../../services/hindsight/mental-models.js';
import { getTemplateScopeMap } from '../../db/crud/mental-models.js';
import { listSessionsByServerBank, listStepsForSession, getStep } from '../../db/crud/research.js';
import { listViewsByBank, getView } from '../../db/crud/views.js';
import { listViewGroupsByBank, getViewGroup } from '../../db/crud/view-groups.js';
import { normalizeEnvelopeForApi } from '../../services/contextual-graph/normalize-model-output.js';
import { resolveMcpScope } from '../scope.js';

export function registerArtifactTools(server) {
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
        if (!Number.isInteger(stepId)) return errorResult(`artifact not found: ${artifact_id}`);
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
}
