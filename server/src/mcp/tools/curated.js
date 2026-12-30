import { z } from 'zod';
import { db } from '../../db/connection.js';
import { errorResult } from '../helpers.js';
import { getStep, getSession, createSessionPage, updateCuratedPage } from '../../db/crud/research.js';
import { getView } from '../../db/crud/views.js';
import { toEnvelope } from '../../services/contextual-graph/to-envelope.js';
import { viewToEnvelope } from '../../services/views/view-to-envelope.js';
import { normalizeEnvelopeForApi } from '../../services/contextual-graph/normalize-model-output.js';
import { verifySectionId, makeSectionId, indexEnvelopeSections } from '../sections.js';
import { resolveMcpScope } from '../scope.js';

export function registerCuratedTools(server) {
  server.registerTool(
    'add_curated_section',
    {
      description: 'COST 0 · local write · ms. Append a section to an existing curated page (created by save_curated_page; list via list_context_artifacts kind=curated_page). kind one of narrative|table|diagram|graph (graph max 1 per page — adding a graph replaces the existing one). payload is the section content exactly as returned by ask (for narrative: {narrative_name, narrative, evidence}; evidence is REQUIRED — a non-empty array of Hindsight memory id strings, caller-curated and excluded from the content hash). The server stamps a deterministic id <kind><index>-<hash8> (same scheme as ask section ids) and rewrites the stored envelope in one update; returns the new section id and per-kind counts. Use delete_curated_section to remove sections by id.',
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
      // Evidence rule (same as save_curated_page): must be a non-empty array
      // of non-empty strings — caller-curated Hindsight memory ids.
      const ev = rest?.evidence;
      if (!Array.isArray(ev) || ev.length === 0 || ev.some((x) => typeof x !== 'string' || !x.trim())) {
        return errorResult('evidence is required: a non-empty array of non-empty Hindsight memory id strings (excluded from the content hash)');
      }
      let newSectionId;
      // Same literal-"\n" repair as save_curated_page so the stored content
      // matches what the canonical normalizer would persist.
      if (kind === 'diagram' && typeof rest.content === 'string') {
        rest.content = rest.content.replace(/\\n/g, '\n');
      }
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
      description: 'COST 0 · local write · ms. Save selected sections from a previous ask result as a curated page in a research session. Stateless: pass the section refs AND their payloads exactly as returned by ask (sections carry deterministic ids <kind><index>-<hash8>; the content hash is re-verified server-side, so tampered content is rejected — the evidence array is REQUIRED on every section (non-empty array of non-empty Hindsight memory id strings; you may pass a subset of the ask memories array for shallow results) and is excluded from the hash). The assembled envelope subset is normalized through the canonical UnifiedEnvelope path and stored verbatim in rstep_envelope — evidence rides along untouched, so the saved page is a valid traceable envelope. The step created_at serves as the effective queried_at for staleness checks against synthesis updated_at. Sections with kind narrative/table/diagram/graph are accepted.',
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
        // Evidence rule: required, non-empty array of non-empty strings
        // (Hindsight memory ids). Excluded from the content hash — it is
        // caller-curated citation metadata, not content.
        const ev = payload.evidence;
        if (!Array.isArray(ev) || ev.length === 0 || ev.some((x) => typeof x !== 'string' || !x.trim())) {
          return errorResult(`Section ${s.id}: evidence is required — a non-empty array of non-empty Hindsight memory id strings`);
        }
        // The canonical normalizer repairs literal "\n" sequences in diagram
        // content; apply the same repair here so hash pinning and storage
        // agree on the content actually persisted.
        if (kindName === 'diagram' && typeof payload.content === 'string') {
          payload.content = payload.content.replace(/\\n/g, '\n');
        }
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
    'save_curated_page_from_view',
    {
      description: 'COST 0 · local write · ms. Convert a saved view (view:<uuid> from list_context_artifacts kind=view) into curated-page sections and write them to a curated page — the MCP equivalent of the Views page "Save to..." button. formats: any of flowchart|table|graph (min 1); the canonical graph is computed once and shared by graph and table outputs. Two write modes: (a) NEW PAGE — omit page_id and pass session_id + title (description optional, shown in list_context_artifacts kind=curated_page); the page + envelope are written in one transaction. (b) EXISTING PAGE — pass page_id (rstep:<id>); sections are appended/merged into that page\'s envelope (graph max 1 per page — adding a graph replaces the existing one); session_id/title are then ignored. The session of the target page must belong to the resolved scope. EVIDENCE RULE: every produced section must cite at least one Hindsight memory id (views carry them on node/edge properties); a view with no evidence is rejected rather than stored untraceable. Returns { status: created|appended, curated_page: { id, title, description?, sections } }.',
      inputSchema: {
        view_id: z.string().min(1).describe('View id (view:<uuid> or bare uuid, as listed by list_context_artifacts kind=view)'),
        formats: z.array(z.enum(['flowchart', 'table', 'graph'])).min(1).max(3).describe('Sections to produce from the view: flowchart (mermaid diagram), graph (canonical nodes/edges), table (node/edge tables derived from the same graph)'),
        page_id: z.string().optional().describe('Existing curated page id (rstep:<id>) to append to. If given, session_id/title/description are ignored and the page\'s session is used.'),
        session_id: z.number().int().optional().describe('Research session id for a NEW page (required when page_id is omitted)'),
        title: z.string().optional().describe('Title for a NEW curated page (required when page_id is omitted; defaults to the view name when omitted together with session_id left out is not allowed — pass title explicitly)'),
        description: z.string().optional().describe('Optional description for a NEW page — surfaced in list_context_artifacts kind=curated_page and used as a selection signal'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ view_id, formats, page_id, session_id, title, description, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);

      const id = String(view_id).replace(/^view:/, '');
      const viewRes = getView(db, id);
      if (!viewRes.success || !viewRes.data || viewRes.data.view_bank_id !== scope.bank_id || viewRes.data.view_server_id !== scope.server_id) {
        return errorResult(`View not found in scope: ${view_id}`);
      }
      const view = viewRes.data;

      const envelope = viewToEnvelope(view, {
        title: view.view_name,
        diagramName: view.view_name || 'View diagram',
        graphName: view.view_name || 'View graph',
        formats,
      });
      const normalized = normalizeEnvelopeForApi(toEnvelope({
        narratives: envelope.narratives,
        graph: envelope.graph.nodes.length || envelope.graph.edges.length ? envelope.graph : undefined,
        tables: envelope.tables,
        diagrams: envelope.diagrams,
      }));

      // Evidence rule: every produced section must cite at least one Hindsight
      // memory id. Views carry evidence on node/edge properties; when the view
      // has none the section is rejected rather than stored untraceable.
      const counts = {
        narrative: normalized.narratives?.length ?? 0,
        table: normalized.tables?.length ?? 0,
        diagram: normalized.diagrams?.length ?? 0,
        graph: normalized.graph?.nodes?.length || normalized.graph?.edges?.length ? 1 : 0,
      };
      const evidenceGap = [];
      for (const d of normalized.diagrams ?? []) if (!Array.isArray(d.evidence) || d.evidence.length === 0) evidenceGap.push(`diagram:${d.name || d.id}`);
      for (const t of normalized.tables ?? []) if (!Array.isArray(t.evidence) || t.evidence.length === 0) evidenceGap.push(`table:${t.name || t.id}`);
      if (counts.graph && !normalized.graph.edges.some((e) => Array.isArray(e.evidence) && e.evidence.length > 0)) {
        evidenceGap.push('graph: no edge carries evidence');
      }
      if (evidenceGap.length > 0) {
        return errorResult(`View has no evidence to cite — refusing to store an untraceable page (missing evidence on: ${evidenceGap.join(', ')})`);
      }

      if (page_id !== undefined) {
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
        // Merge into the existing envelope: append tables/diagrams, replace graph.
        const current = normalizeEnvelopeForApi(stepRes.data.rstep_envelope ?? { narratives: [], tables: [], diagrams: [], graph: { name: '', nodes: [], edges: [] } });
        const strip = (list) => (list ?? []).map((s) => { const { id: _id, ...rest } = s ?? {}; return rest; });
        current.tables = strip(current.tables);
        current.diagrams = strip(current.diagrams);
        if (current.graph) { const { id: _g, ...grest } = current.graph; current.graph = grest; }
        current.tables.push(...strip(normalized.tables));
        current.diagrams.push(...strip(normalized.diagrams));
        if (counts.graph) { const { id: _g, ...grest } = normalized.graph; current.graph = grest; }
        Object.assign(current, indexEnvelopeSections({ ...current, narratives: strip(current.narratives) }).envelope);
        const ok = updateCuratedPage(db, stepId, { rstep_envelope: current });
        if (!ok.success) return errorResult(ok.error || 'update failed');
        return {
          content: [{ type: 'text', text: JSON.stringify({
            status: 'appended',
            curated_page: { id: `rstep:${stepId}`, session_id: stepRes.data.rs_id, title: stepRes.data.rstep_intent_text },
            added: counts,
          }, null, 2) }],
        };
      }

      if (session_id === undefined) return errorResult('session_id is required when page_id is omitted (create a new page; list sessions via list_sessions)');
      const pageTitle = (title ?? '').trim() || view.view_name || 'View page';
      const sessionCheck = getSession(db, session_id);
      if (!sessionCheck.success || !sessionCheck.data) return errorResult(`Research session not found: ${session_id}`);
      const session = sessionCheck.data;
      if ((session.rs_server_id != null && String(session.rs_server_id) !== String(scope.server_id)) || String(session.rs_bank_id) !== scope.bank_id) {
        return errorResult(`Session ${session_id} does not belong to the resolved scope (server_id=${scope.server_id}, bank_id=${scope.bank_id})`);
      }

      let stepId = null;
      try {
        db.exec('BEGIN IMMEDIATE');
        const created = createSessionPage(db, session_id, pageTitle, description?.trim() || null);
        if (!created.success) throw new Error(created.error || 'createSessionPage failed');
        stepId = created.data;
        const updated = updateCuratedPage(db, stepId, { rstep_envelope: normalized });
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
          curated_page: { id: `rstep:${stepId}`, session_id, title: pageTitle, ...(description?.trim() ? { description: description.trim() } : {}), sections: counts.diagram + counts.table + counts.graph, created_at: step?.data?.rstep_created_at ?? null },
          added: counts,
        }, null, 2) }],
      };
    },
  );
}
