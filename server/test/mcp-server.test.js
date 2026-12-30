import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mcpHandler, mcpManageHandler, createQueryMcpServer, createManageMcpServer } from '../src/mcp/server.js';
import { MERMAID_DIAGRAM_TYPES } from '@architxt/aql';
import { loadFragment } from '../src/prompts/fragment-loader.js';
import { db } from '../src/db/connection.js';
import { upsertNode, upsertEdge } from '../src/db/crud/contextual-graph.js';

// Stub Hindsight server for the shallow-ask recall path.
let stubHindsight;
let stubPort;
let stubServerId;
let lastSearchQ = null;
let lastSearchLimit = null;
before(async () => {
  stubHindsight = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url.endsWith('/memories/recall')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          results: [
            { memory: { id: 'mem-aaa', type: 'observation', context: 'ctx A', mentioned_at: 1700000000, summary: 'SHOULD-NOT-APPEAR full summary text' } },
            { memory: { id: 'mem-bbb', type: 'world_knowledge', context: 'ctx B', mentioned_at: 1700000100, summary: 'SHOULD-NOT-APPEAR either' } },
          ],
          source_facts: { 'mem-aaa': { id: 'mem-aaa', text: 'SHOULD-NOT-APPEAR fact text', document_id: 'doc-1' } },
        }));
        return;
      }
      if (req.url.includes('/mental-models/search')) {
        const url = new URL(req.url, 'http://stub');
        lastSearchQ = url.searchParams.get('q');
        lastSearchLimit = url.searchParams.get('limit');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          total: 2,
          results: [
            { id: 'mm-refund-policy', name: 'Refund Policy', source_query: 'What is the refund policy?', snippet: 'Refunds are issued within 30 days…', score: 0.91, updated_at: '2026-12-10T00:00:00Z' },
            { id: 'mm-logistics', name: 'Acme Logistics account', source_query: null, snippet: 'Shipping via Acme…', score: 0.42, updated_at: null },
          ],
        }));
        return;
      }
      const mmMatch = req.url.match(/\/mental-models\/([^/?]+)/);
      if (mmMatch) {
        const extId = decodeURIComponent(mmMatch[1]);
        const known = {
          'mm-refund-policy': { id: extId, name: 'Refund Policy', source_query: 'What is the refund policy?', tags: ['policy'], created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' },
          'mm-logistics': { id: extId, name: 'Acme Logistics account', source_query: null, tags: [], created_at: '2026-12-02T00:00:00Z', updated_at: null },
        };
        if (known[extId]) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(known[extId]));
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
        }
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise((resolve) => stubHindsight.listen(0, '127.0.0.1', resolve));
  stubPort = stubHindsight.address().port;
  stubServerId = db.prepare('INSERT INTO servers (svr_base_url, svr_name) VALUES (?, ?)').run(`http://127.0.0.1:${stubPort}`, 'stub-hindsight').lastInsertRowid;
});
after(() => stubHindsight?.close());

function mcpRequest(method, params = {}, id = 1) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
  };
  if (method === 'tools/call' && params.name) headers['mcp-name'] = params.name;
  if (method === 'resources/read' && params.uri) headers['mcp-name'] = params.uri;
  return new Request('http://localhost/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
}

async function callTool(name, args = {}) {
  const res = await mcpHandler.fetch(mcpRequest('tools/call', { name, arguments: args }));
  assert.equal(res.status, 200);
  const body = await res.json();
  return body;
}

async function callManageTool(name, args = {}) {
  const res = await mcpManageHandler.fetch(mcpRequest('tools/call', { name, arguments: args }));
  assert.equal(res.status, 200);
  const body = await res.json();
  return body;
}

describe('MCP stateless endpoints', () => {
  it('creates a fresh McpServer per request (no shared instance)', () => {
    assert.notEqual(createQueryMcpServer(), createQueryMcpServer());
    assert.notEqual(createManageMcpServer(), createManageMcpServer());
  });

  it('query endpoint lists only the query surface (no health/list_documents)', async () => {
    const res = await mcpHandler.fetch(mcpRequest('tools/list'));
    assert.equal(res.status, 200);
    const body = await res.json();
    const names = body.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['add_curated_section', 'arrange_view', 'ask', 'ask_initial', 'common_links', 'create_session', 'delete_curated_section', 'delete_session', 'delete_view', 'delete_view_group', 'find_paths', 'get_chunk', 'get_context_artifact', 'get_entity_graph', 'get_memory', 'get_operation', 'graph_stats', 'group_view_nodes', 'list_banks', 'list_context_artifacts', 'list_edge_types', 'list_entities', 'list_entity_types', 'list_operations', 'list_servers', 'list_sessions', 'list_synthesis_templates', 'list_view_groups', 'resolve_memory_evidence', 'save_curated_page', 'save_curated_page_from_view', 'save_view', 'save_view_group', 'search_content', 'search_edges', 'search_entities', 'update_session', 'update_view', 'update_view_group']);
  });

  it('manage endpoint lists manage-surface tools only (hard split)', async () => {
    const res = await mcpManageHandler.fetch(mcpRequest('tools/list'));
    assert.equal(res.status, 200);
    const body = await res.json();
    const names = body.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names.sort(), ['delete_context', 'delete_edge_type', 'delete_entity', 'delete_entity_type', 'entity_candidates', 'entity_histogram', 'get_entity_relations', 'get_next_entity_id', 'health', 'list_changes', 'list_contexts_manage', 'list_documents', 'list_edge_types_manage', 'list_entities_manage', 'list_entity_relations_manage', 'list_entity_type_relations_manage', 'list_entity_types_manage', 'save_context', 'save_edge_type', 'save_entities', 'save_entity', 'save_entity_relation', 'save_entity_type', 'save_entity_type_relation', 'set_document_context', 'undo_change', 'update_context', 'update_edge_type', 'update_entity', 'update_entity_type', 'update_entity_type_relation', 'delete_entity_relation', 'delete_entity_type_relation'].sort());
  });

  it('hard split: query endpoint rejects manage tools and vice versa', async () => {
    const q = await callTool('health');
    assert.ok(q.error || q.result?.isError);
    const q2 = await callTool('list_documents', { limit: 5 });
    assert.ok(q2.error || q2.result?.isError);
    const m = await callManageTool('ask', { question: 'test' });
    assert.ok(m.error || m.result?.isError);
    const m2 = await callManageTool('search_entities', { query: 'x' });
    assert.ok(m2.error || m2.result?.isError);
  });

  it('list_synthesis_templates returns template catalog with source queries', async () => {
    const body = await callTool('list_synthesis_templates');
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.count >= 3);
    assert.ok(Array.isArray(payload.templates));
    const roles = payload.templates.map((t) => t.role);
    assert.ok(roles.includes('entity-summary-{entity-id}'));
    assert.ok(roles.includes('entity-capabilities-{entity-id}'));
    assert.ok(!roles.some((r) => String(r).startsWith('discover-')), 'discovery template is no longer seeded');
    const first = payload.templates[0];
    assert.ok(first.source_query && first.source_query.includes('#'));
    assert.ok('ext_id_pattern' in first && 'max_tokens' in first);
  });

  it('list_synthesis_templates filters by role', async () => {
    const body = await callTool('list_synthesis_templates', { role: 'edge' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.templates.every((t) => t.role.includes('edge')));
    assert.ok(payload.count >= 1);
  });

  it('list_synthesis_templates rows carry derivation scope and scope filter works', async () => {
    const all = await callTool('list_synthesis_templates');
    const allP = JSON.parse(all.result.content[0].text);
    assert.ok(allP.templates.every((t) => ['node', 'edge', 'seed'].includes(t.scope)));
    const edge = await callTool('list_synthesis_templates', { scope: 'edge' });
    const edgeP = JSON.parse(edge.result.content[0].text);
    assert.ok(edgeP.count >= 1);
    assert.ok(edgeP.templates.every((t) => t.scope === 'edge'));
    const node = await callTool('list_synthesis_templates', { scope: 'node' });
    const nodeP = JSON.parse(node.result.content[0].text);
    assert.ok(nodeP.templates.every((t) => t.scope === 'node'));
  });

  it('list_context_artifacts rows carry scope; scope=edge returns only relationship syntheses', async () => {
    // seed: one node, one edge to a second node, with edge provenance ref
    upsertNode(db, 1, 'test-scope', 'sys:AAA-001', ['System'], { display_name: 'Alpha' });
    upsertNode(db, 1, 'test-scope', 'sys:BBB-001', ['System'], { display_name: 'Beta' });
    upsertEdge(db, 1, 'test-scope', 'e-aaa-bbb', 'sys:AAA-001', 'sys:BBB-001', 'sends', {
      provenance: { source: 'contextual-graph', model_refs: [{ model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', ext_id: 'edge-ctx-sys:AAA-001|sys:BBB-001', scope: { edge_id: 'e-aaa-bbb' } }] },
    });
    const { createMentalModel } = await import('../src/db/crud/mental-models.js');
    createMentalModel(db, { mm_ext_id: 'entity-summary-sys:AAA-001', mm_name: 'Summary Alpha', mm_is_template: 'false' });

    const edgeOnly = await callTool('list_context_artifacts', { entities: ['alpha'], server_id: 1, bank_id: 'test-scope', kinds: ['synthesis'], scope: 'edge' });
    const p = JSON.parse(edgeOnly.result.content[0].text);
    assert.ok(p.artifacts.length >= 1);
    assert.ok(p.artifacts.every((a) => a.scope === 'edge'));
    assert.ok(p.artifacts.some((a) => a.id === 'edge-ctx-sys:AAA-001|sys:BBB-001' && a.edge_id === 'e-aaa-bbb'));

    const nodeOnly = await callTool('list_context_artifacts', { entities: ['alpha'], server_id: 1, bank_id: 'test-scope', kinds: ['synthesis'], scope: 'node' });
    const np = JSON.parse(nodeOnly.result.content[0].text);
    assert.ok(np.artifacts.every((a) => a.scope === 'node'));
    assert.ok(np.artifacts.some((a) => a.id === 'entity-summary-sys:AAA-001'));
  });

  it('health tool returns ok status (manage endpoint)', async () => {
    const body = await callManageTool('health');
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.status, 'ok');
    assert.ok(!Number.isNaN(Date.parse(payload.timestamp)));
  });

  it('list_documents tool returns a documents array (manage endpoint)', async () => {
    const body = await callManageTool('list_documents', { limit: 5 });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(typeof payload.count, 'number');
    assert.ok(Array.isArray(payload.documents));
    assert.ok(payload.documents.length <= 5);
  });

  it('manage entity-type CRUD round-trip with pattern validation', async () => {
    const list0 = JSON.parse((await callManageTool('list_entity_types_manage')).result.content[0].text);
    // create a patterned type
    const created = JSON.parse((await callManageTool('save_entity_type', {
      type_name: 'mcp-test-type', uses_entity_id_pattern: true,
      id_format_prefix: 'TST', min_id_digits: 3, id_separator: '-',
    })).result.content[0].text);
    assert.equal(typeof created.id, 'number');
    // invalid prefix rejected by crud normalizer
    const bad = await callManageTool('save_entity_type', { type_name: 'mcp-bad', uses_entity_id_pattern: true, id_format_prefix: 'B@D' });
    assert.ok(bad.result.isError);
    // update
    const upd = await callManageTool('update_entity_type', { id: created.id, description: 'updated' });
    assert.deepEqual(JSON.parse(upd.result.content[0].text), { success: true });
    const list1 = JSON.parse((await callManageTool('list_entity_types_manage')).result.content[0].text);
    const row = list1.entity_types.find((t) => t.id === created.id);
    assert.equal(row.description, 'updated');
    assert.equal(row.uses_entity_id_pattern, true);
    assert.ok(!('et_type_name' in row), 'no db-style column names leak');
    // delete
    const del = await callManageTool('delete_entity_type', { id: created.id });
    assert.deepEqual(JSON.parse(del.result.content[0].text), { success: true });
    assert.equal(list0.count, JSON.parse((await callManageTool('list_entity_types_manage')).result.content[0].text).count);
  });

  it('manage entity CRUD: next-id, aliases uniqueness, update, delete', async () => {
    // unique type name per run — the suite shares the dev DB, so a leftover
    // 'mcp-ent-type' from a previous run would make this save fail
    const tname = `mcp-ent-type-${Date.now().toString(36)}`;
    // patterned type
    const t = JSON.parse((await callManageTool('save_entity_type', {
      type_name: tname, uses_entity_id_pattern: true, id_format_prefix: 'ENT', min_id_digits: 3, id_separator: '-',
    })).result.content[0].text);
    // next id from empty type
    const next1 = JSON.parse((await callManageTool('get_next_entity_id', { type_id: t.id })).result.content[0].text);
    assert.equal(next1.next_entity_id, 'ENT-001');
    // create entity with aliases
    const e = JSON.parse((await callManageTool('save_entity', {
      type_name: tname, entity_id: 'ENT-001', name: 'Entity One', aliases: ['E1', 'First'],
    })).result.content[0].text);
    assert.equal(e.entity_id, 'ENT-001');
    assert.deepEqual(e.aliases, ['E1', 'First']);
    // next id now skips existing
    const next2 = JSON.parse((await callManageTool('get_next_entity_id', { type_id: t.id })).result.content[0].text);
    assert.equal(next2.next_entity_id, 'ENT-002');
    // exclude_entity_id skips own id
    const next3 = JSON.parse((await callManageTool('get_next_entity_id', { type_id: t.id, exclude_entity_id: 'ENT-001' })).result.content[0].text);
    assert.equal(next3.next_entity_id, 'ENT-002');
    // duplicate alias rejected
    const dup = await callManageTool('save_entity', { type_name: tname, entity_id: 'ENT-009', name: 'Other', aliases: ['E1'] });
    assert.ok(dup.result.isError);
    // update entity incl. alias change
    const upd = await callManageTool('update_entity', { id: e.id, name: 'Entity One Renamed', aliases: ['E1b'] });
    assert.deepEqual(JSON.parse(upd.result.content[0].text), { success: true });
    // list filter by alias substring
    const lst = JSON.parse((await callManageTool('list_entities_manage', { query: 'e1b' })).result.content[0].text);
    assert.ok(lst.entities.some((r) => r.id === e.id));
    // delete entity, then type (RESTRICT would fail otherwise)
    await callManageTool('delete_entity', { id: e.id });
    const del = await callManageTool('delete_entity_type', { id: t.id });
    assert.deepEqual(JSON.parse(del.result.content[0].text), { success: true });
  });

  it('manage contexts: CRUD round-trip + document attach/detach', async () => {
    // find a document to attach to (shared dev DB)
    const docs = JSON.parse((await callManageTool('list_documents', { limit: 1 })).result.content[0].text);
    assert.ok(docs.documents.length >= 1, 'a document exists for attach test');
    const docId = docs.documents[0].id;
    const docCtxBefore = db.prepare('SELECT ctxt_id FROM documents WHERE doc_id = ?').get(docId)?.ctxt_id ?? null;

    // create
    const created = JSON.parse((await callManageTool('save_context', {
      description: `mcp-test-ctx-${Date.now().toString(36)}`,
    })).result.content[0].text);
    assert.equal(typeof created.id, 'number');

    // appears in list with api field names only
    const list = JSON.parse((await callManageTool('list_contexts_manage')).result.content[0].text);
    const row = list.contexts.find((c) => c.id === created.id);
    assert.ok(row);
    assert.equal(row.generated_by, 'user');
    assert.ok(!('ctxt_desc' in row), 'no db-style column names leak');

    // update
    const upd = await callManageTool('update_context', { id: created.id, description: `mcp-test-ctx-upd-${Date.now().toString(36)}` });
    assert.deepEqual(JSON.parse(upd.result.content[0].text), { success: true });

    // attach to document
    const attach = JSON.parse((await callManageTool('set_document_context', { document_ids: [docId], context_id: created.id })).result.content[0].text);
    assert.equal(attach.docsUpdated, 1);
    assert.equal(db.prepare('SELECT ctxt_id FROM documents WHERE doc_id = ?').get(docId).ctxt_id, created.id);
    // usage count reflects the attach
    const list2 = JSON.parse((await callManageTool('list_contexts_manage')).result.content[0].text);
    assert.equal(list2.contexts.find((c) => c.id === created.id).usage_count, 1);

    // detach
    const detach = JSON.parse((await callManageTool('set_document_context', { document_ids: [docId], context_id: null })).result.content[0].text);
    assert.equal(detach.docsUpdated, 1);
    assert.equal(db.prepare('SELECT ctxt_id FROM documents WHERE doc_id = ?').get(docId).ctxt_id, null);
    // restore whatever context the doc had before this test
    db.prepare('UPDATE documents SET ctxt_id = ? WHERE doc_id = ?').run(docCtxBefore, docId);

    // unknown context rejected
    const bad = await callManageTool('set_document_context', { document_ids: [docId], context_id: 999999999 });
    assert.ok(bad.result.isError);

    // delete
    const del = await callManageTool('delete_context', { id: created.id });
    assert.deepEqual(JSON.parse(del.result.content[0].text), { success: true });
    const list3 = JSON.parse((await callManageTool('list_contexts_manage')).result.content[0].text);
    assert.ok(!list3.contexts.some((c) => c.id === created.id));
  });

  it('manage save_entities: batch create with per-item results and sequential auto-ids', async () => {
    const suffix = Date.now().toString(36);
    const tname = `mcp-batch-type-${suffix}`;
    const t = JSON.parse((await callManageTool('save_entity_type', {
      type_name: tname, uses_entity_id_pattern: true, id_format_prefix: 'BAT', min_id_digits: 3, id_separator: '-',
    })).result.content[0].text);

    // batch: two patterned (auto-id) + one duplicate-by-name + one bad type
    const batch = JSON.parse((await callManageTool('save_entities', {
      entities: [
        { type_name: tname, name: `Batch A ${suffix}` },
        { type_name: tname, name: `Batch B ${suffix}`, aliases: [`BB-${suffix}`] },
        { type_name: tname, name: `Batch A ${suffix}` }, // duplicate name -> per-item failure
        { type_name: `no-such-type-${suffix}`, name: 'Nope' },
      ],
    })).result.content[0].text);
    assert.equal(batch.created, 2);
    assert.equal(batch.failed, 2);
    assert.equal(batch.results.length, 4);
    // sequential auto-allocation: BAT-001 then BAT-002 (or next free pair on shared DB)
    const okRows = batch.results.filter((r) => r.ok).map((r) => r.entity);
    assert.ok(okRows.every((r) => /^BAT-\d{3}$/.test(r.entity_id)));
    assert.notEqual(okRows[0].entity_id, okRows[1].entity_id);
    assert.ok(!('ent_name' in okRows[0]), 'no db-style column names leak');
    // failures carry the entry context, not a throw
    const dup = batch.results.find((r) => !r.ok && r.name === `Batch A ${suffix}` && r.type_name === tname);
    assert.ok(dup && /Duplicate/.test(dup.error), 'duplicate reported per-item');
    const badType = batch.results.find((r) => !r.ok && r.type_name.startsWith('no-such-type'));
    assert.ok(badType && /not found/.test(badType.error));

    // cleanup
    for (const r of okRows) await callManageTool('delete_entity', { id: r.id });
    await callManageTool('delete_entity_type', { id: t.id });
  });

  it('manage scoped related entities: related_type on type, related_entity_id on entity create/update', async () => {
    // find the seeded "exposes" edge type
    const edges = JSON.parse((await callManageTool('list_edge_types_manage')).result.content[0].text);
    const exposes = edges.edge_types.find((e) => e.type_name === 'exposes');
    assert.ok(exposes, 'seeded exposes edge type exists');
    // unique type names per run — the suite shares the dev DB, so leftovers
    // from a previous failed run (e.g. an orphaned 'mcp-rel-base') would make
    // these saves fail and the listing lookup return undefined
    const suffix = Date.now().toString(36);
    const baseName = `mcp-rel-base-${suffix}`;
    const scopedName = `mcp-rel-scoped-${suffix}`;
    // base (scoping) type + scoped type linked via exposes
    const base = JSON.parse((await callManageTool('save_entity_type', {
      type_name: baseName, uses_entity_id_pattern: true, id_format_prefix: 'BAS', min_id_digits: 3, id_separator: '-',
    })).result.content[0].text);
    const scoped = JSON.parse((await callManageTool('save_entity_type', {
      type_name: scopedName,
      related_type_id: base.id, related_edge_type_id: exposes.id,
    })).result.content[0].text);
    // type listing carries the related link
    const types = JSON.parse((await callManageTool('list_entity_types_manage')).result.content[0].text);
    const scopedRow = types.entity_types.find((t) => t.id === scoped.id);
    assert.equal(scopedRow.related_type_id, base.id);
    assert.equal(scopedRow.related_edge_type_id, exposes.id);
    // scoped create without related_entity_id is rejected — unique id per run
    // since entity_id is globally unique on the shared dev DB
    const uid = () => `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
    const noRel = await callManageTool('save_entity', { type_name: scopedName, entity_id: uid(), name: `NoParent-${Date.now().toString(36)}` });
    assert.ok(noRel.result.isError);
    // base entity to scope against
    const pid = uid();
    const parentR = await callManageTool('save_entity', {
      type_name: baseName, entity_id: pid, name: `Base-${pid}`,
    });
    const parent = JSON.parse(parentR.result.content[0].text);
    const parentId = parent.id ?? parent.ent_id ?? pid;
    // scoped create: stored name keeps the local name, local name kept as first alias
    const cid = uid();
    const child = JSON.parse((await callManageTool('save_entity', {
      type_name: scopedName, entity_id: cid, name: 'POST /orders', related_entity_id: parentId,
    })).result.content[0].text);
    assert.equal(String(child.related_entity_id), String(pid));
    assert.equal(child.related_entity_ref, pid);
    assert.equal(child.name, 'POST /orders');
    // list filter by related_entity_id
    const scopedList = JSON.parse((await callManageTool('list_entities_manage', { related_entity_id: parentId })).result.content[0].text);
    assert.ok(scopedList.entities.some((r) => r.id === child.id));
    assert.ok(scopedList.entities.every((r) => String(r.related_entity_id) === String(parentId)));
    // same local name in the SAME scope is rejected (name uniqueness is scoped to the parent)
    const sameScopeDup = await callManageTool('save_entity', {
      type_name: scopedName, entity_id: uid(), name: 'POST /orders', related_entity_id: parentId,
    });
    assert.ok(sameScopeDup.result.isError, 'same-scope duplicate name rejected');
    // same local name under a DIFFERENT related entity is allowed
    const pid2 = uid();
    const parent2 = JSON.parse((await callManageTool('save_entity', {
      type_name: baseName, entity_id: pid2, name: `Base-${pid2}`,
    })).result.content[0].text);
    const parent2Id = parent2.id ?? parent2.ent_id ?? pid2;
    const cid2 = uid();
    const crossOk = await callManageTool('save_entity', {
      type_name: scopedName, entity_id: cid2, name: 'POST /orders', related_entity_id: parent2Id,
    });
    assert.ok(!crossOk.result.isError, 'cross-scope duplicate name allowed');
    assert.equal(JSON.parse(crossOk.result.content[0].text).name, 'POST /orders');
    // but the entity_id must still be globally unique
    const idDup = await callManageTool('save_entity', {
      type_name: scopedName, entity_id: cid, name: 'Something Else', related_entity_id: parent2Id,
    });
    assert.ok(idDup.result.isError, 'global entity_id uniqueness still enforced');
    // update re-points the related link
    const upd = await callManageTool('update_entity', { id: child.id, related_entity_id: parent2Id });
    assert.deepEqual(JSON.parse(upd.result.content[0].text), { success: true });
    const after = JSON.parse((await callManageTool('list_entities_manage', { query: cid })).result.content[0].text);
    const childRow = after.entities.find((r) => r.id === child.id);
    assert.equal(String(childRow.related_entity_id), String(parent2Id));
    assert.equal(childRow.related_entity_ref, pid2);
    // cleanup (children first, then types)
    const allScoped = JSON.parse((await callManageTool('list_entities_manage', {})).result.content[0].text);
    for (const r of allScoped.entities.filter((r) => r.type_name === scopedName || r.type_name === baseName)) {
      await callManageTool('delete_entity', { id: r.id });
    }
    await callManageTool('delete_entity_type', { id: scoped.id });
    await callManageTool('delete_entity_type', { id: base.id });
  });

  it('manage edge-type CRUD with slug validation', async () => {
    const created = JSON.parse((await callManageTool('save_edge_type', {
      type_name: 'mcp-test-edge', description: 'test edge', archimate_relationship: 'serving',
    })).result.content[0].text);
    assert.equal(typeof created.id, 'number');
    // uppercase name rejected
    const bad = await callManageTool('save_edge_type', { type_name: 'BadName', description: 'x' });
    assert.ok(bad.result.isError);
    // duplicate name rejected
    const dup = await callManageTool('save_edge_type', { type_name: 'mcp-test-edge', description: 'dup' });
    assert.ok(dup.result.isError);
    // invalid archimate relationship rejected by zod enum
    const badRel = await callManageTool('update_edge_type', { id: created.id, archimate_relationship: 'nonsense' });
    assert.ok(badRel.error || badRel.result?.isError);
    // valid update + list + delete
    await callManageTool('update_edge_type', { id: created.id, c4_description: 'calls' });
    const list = JSON.parse((await callManageTool('list_edge_types_manage')).result.content[0].text);
    const row = list.edge_types.find((r) => r.id === created.id);
    assert.equal(row.c4_description, 'calls');
    assert.ok(!('edt_type_name' in row), 'no db-style column names leak');
    const del = await callManageTool('delete_edge_type', { id: created.id });
    assert.deepEqual(JSON.parse(del.result.content[0].text), { success: true });
  });

  it('entity_histogram aggregates doc lines and flags matched entities, never returns text', async () => {
    const { createDocument, deleteDocument } = await import('../src/db/crud/documents.js');
    const suffix = Date.now().toString(36);
    const docRes = createDocument(db, {
      doc_source_path: `mcp://test/hist-${suffix}.md`, doc_filename: 'hist.md',
      doc_content: `Granite Billing runs the invoices\nGranite Billing again\nSomething else entirely\nACME${suffix} appears here\n`,
      doc_status: 'processed',
    });
    const docId = docRes.success ? docRes.data : docRes;
    // one pre-existing entity whose name appears in the doc
    const t = JSON.parse((await callManageTool('save_entity_type', { type_name: `mcp-hist-${suffix}` })).result.content[0].text);
    const e = JSON.parse((await callManageTool('save_entity', { type_name: `mcp-hist-${suffix}`, entity_id: `ACME-${suffix}`, name: `ACME${suffix}` })).result.content[0].text);

    const body = await callManageTool('entity_histogram', { document_ids: [docId], min_support: 1, max_entries: 50 });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(Array.isArray(payload.entries));
    assert.ok(payload.documents.some((d) => d.id === docId));
    const acme = payload.entries.find((en) => en.value.toLowerCase() === `acme${suffix}`);
    assert.ok(acme, 'ACME token present');
    assert.equal(acme.matched?.entityId, `ACME-${suffix}`);
    assert.equal(acme.matched?.via, 'name');
    // aggregates only: the payload carries token values + short context windows,
    // never the full document body
    assert.ok(!JSON.stringify(payload).includes('Granite Billing runs the invoices\n'));
    // unknown doc id -> isError
    const bad = await callManageTool('entity_histogram', { document_ids: [999999] });
    assert.ok(bad.result?.isError);

    await callManageTool('delete_entity', { id: e.id });
    await callManageTool('delete_entity_type', { id: t.id });
    deleteDocument(db, docId);
  });

  it('list_servers tool returns configured servers', async () => {
    const body = await callTool('list_servers');
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(typeof payload.count, 'number');
    assert.ok(Array.isArray(payload.servers));
    for (const s of payload.servers) {
      assert.ok('id' in s && 'name' in s && 'base_url' in s);
    }
  });

  it('list_banks tool returns isError for an unreachable server', async () => {
    const body = await callTool('list_banks', { server_id: 999999 });
    assert.equal(body.result.isError, true);
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.error);
  });

  it('rejects unknown tools with a JSON-RPC error', async () => {
    const body = await callTool('does_not_exist');
    assert.ok(body.error || body.result?.isError);
  });

  it('ask default is SYNCHRONOUS: unreachable scope returns inline isError (no handle)', async () => {
    const body = await callTool('ask', { question: 'payments', server_id: 999999, bank_id: 'x' });
    // sync default: no operation_id, isError inline with the AQL error
    assert.equal(body.result.isError, true);
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(!('operation_id' in payload));
    assert.ok(payload.error);
  });

  it('ask async=true returns an operation handle; get_operation surfaces parser errors', async () => {
    const body = await callTool('ask', { question: '#graph\n#graph\n#end', async: true, server_id: 999999, bank_id: 'x' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.match(payload.operation_id, /^mcp-ask-/);
    assert.equal(payload.status, 'running');
    // poll until terminal (local, should settle fast)
    let op;
    for (let i = 0; i < 20; i++) {
      const poll = await callTool('get_operation', { operation_id: payload.operation_id });
      op = JSON.parse(poll.result.content[0].text).operation;
      if (op.pop_status === 'completed' || op.pop_status === 'failed') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(op.pop_status, 'failed');
    assert.match(op.pop_error_message, /AQL error/);
  });

  it('get_operation returns isError for unknown operation_id', async () => {
    const body = await callTool('get_operation', { operation_id: 'mcp-ask-does-not-exist' });
    assert.equal(body.result.isError, true);
  });

  it('ask async=true returns an operation handle without blocking', async () => {
    const body = await callTool('ask', { question: 'test', async: true, server_id: 999999, bank_id: 'x' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.match(payload.operation_id, /^mcp-ask-/);
    assert.equal(payload.status, 'running');
  });

  it('ask accepts mode shallow|deep + async flag in its schema; shallow async returns a handle', async () => {
    const res = await mcpHandler.fetch(mcpRequest('tools/list'));
    const tools = (await res.json()).result.tools;
    const ask = tools.find((t) => t.name === 'ask');
    assert.deepEqual(ask.inputSchema.properties.mode.enum, ['shallow', 'deep']);
    assert.equal(ask.inputSchema.properties.async.type, 'boolean');
    const body = await callTool('ask', { question: 'test', mode: 'shallow', async: true, server_id: 999999, bank_id: 'x' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.match(payload.operation_id, /^mcp-ask-/);
    assert.equal(payload.status, 'running');
  });

  it('ask shallow sync on unreachable scope returns inline isError (recall path, no crash)', async () => {
    const body = await callTool('ask', { question: 'payments', mode: 'shallow', server_id: 999999, bank_id: 'x' });
    assert.equal(body.result.isError, true);
    assert.ok(!('operation_id' in JSON.parse(body.result.content[0].text)));
  });

  it('ask shallow sync returns the results table but OMITS the duplicated source-facts section (MCP surface)', async () => {
    const body = await callTool('ask', { question: 'acmecore', mode: 'shallow', server_id: stubServerId, bank_id: 'main' });
    assert.notEqual(body.result.isError, true);
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.status, 'completed');
    assert.equal(payload.mode, 'shallow');
    const narrative = payload.envelope.narratives[0].narrative;
    // Unified-envelope contract: the section title lives in narrative_name and
    // the body stays content-only, so the UI synthesizes the icon heading.
    assert.equal(payload.envelope.narratives[0].narrative_name, 'Results - acmecore');
    assert.ok(!/^#{1,6}\s*Results\s*-/m.test(narrative), 'no title heading embedded in body');
    assert.ok(narrative.includes('SHOULD-NOT-APPEAR full summary text'), 'results table keeps full memory text');
    assert.ok(!narrative.includes('Source Facts'), 'source-facts section must be omitted on the MCP surface');
    assert.ok(!narrative.includes('SHOULD-NOT-APPEAR fact text'));
    assert.match(payload.sections.find((s) => s.kind === 'narrative').id, /^n0-/);
    assert.deepEqual(payload.section_counts, { narrative: 1, graph: 1, table: 0, diagram: 0 });
  });

  it('search_entities queries the local graph and returns matches (no Hindsight call)', async () => {
    const body = await callTool('search_entities', { query: 'definitely-no-such-entity-xyz', server_id: 999999, bank_id: 'x' });
    // local graph lookup: unreachable server id is fine, just yields zero matches
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 0);
    assert.ok(Array.isArray(payload.entities));
  });

  it('list_entities enumerates nodes with entity_type filter, query filter, and paging', async () => {
    upsertNode(db, 1, 'test-list-entities', 'a-svc:SVC-AAA', ['a-svc'], { display_name: 'Billing API', aliases: ['billing'] });
    upsertNode(db, 1, 'test-list-entities', 'a-svc:SVC-BBB', ['a-svc'], { display_name: 'Ledger API' });
    upsertNode(db, 1, 'test-list-entities', 'a-com:COM-CCC', ['a-com'], { display_name: 'AcmeCore' });

    // no filters: all three, with total for paging
    let body = await callTool('list_entities', { server_id: 1, bank_id: 'test-list-entities' });
    let payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.total, 3);
    assert.equal(payload.count, 3);

    // entity_type filter
    body = await callTool('list_entities', { entity_type: 'a-svc', server_id: 1, bank_id: 'test-list-entities' });
    payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.total, 2);
    assert.ok(payload.entities.every((e) => e.labels.includes('a-svc')));

    // query filter matches aliases (OR tokens)
    body = await callTool('list_entities', { query: 'billing', server_id: 1, bank_id: 'test-list-entities' });
    payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.total, 1);
    assert.equal(payload.entities[0].id, 'a-svc:SVC-AAA');

    // paging: limit 1 + offset 1 returns second page of the unfiltered set
    body = await callTool('list_entities', { limit: 1, offset: 1, server_id: 1, bank_id: 'test-list-entities' });
    payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 1);
    assert.equal(payload.total, 3);
    assert.equal(payload.offset, 1);
  });

  it('search_entities matches any query token (OR) incl. aliases, case-insensitive', async () => {
    // Seed two nodes under a test bank on the seeded server (id 1): one with
    // an alias, one only by label.
    upsertNode(db, 1, 'test-or-search', 'sys:PAY-001', ['System'], { display_name: 'Payment Gateway', aliases: ['paygw', 'billing hub'] });
    upsertNode(db, 1, 'test-or-search', 'sys:INT-AAR', ['Integration'], { display_name: 'Widget Connector' });

    // single token via alias, different case
    let body = await callTool('search_entities', { query: 'PAYGW', server_id: 1, bank_id: 'test-or-search' });
    let payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 1);
    assert.equal(payload.entities[0].id, 'sys:PAY-001');

    // multi-word OR: neither node contains the full phrase, both match a token
    body = await callTool('search_entities', { query: 'paygw widget', server_id: 1, bank_id: 'test-or-search' });
    payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 2);
    const ids = payload.entities.map((e) => e.id).sort();
    assert.deepEqual(ids, ['sys:INT-AAR', 'sys:PAY-001']);
  });

  it('search_entities zero-hit falls back to entity-type catalog and returns typed nodes', async () => {
    // Seed an entity type "a-svc" (ApplicationService) and nodes labelled with it
    db.prepare("INSERT OR IGNORE INTO entity_types (et_type_name, et_description, et_archimate_element) VALUES ('a-svc', 'Exposed application service or API that other components consume.', 'ApplicationService')").run();
    upsertNode(db, 1, 'test-type-fallback', 'a-svc:SVC-AAC', ['a-svc'], { display_name: 'Retrieve Customer Profile' });
    upsertNode(db, 1, 'test-type-fallback', 'a-com:COM-AAA', ['a-com'], { display_name: 'AcmeCore' });

    // "service" matches the a-svc type description but no node name/label directly
    const body = await callTool('search_entities', { query: 'service element specification', server_id: 1, bank_id: 'test-type-fallback' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.count >= 1, 'expected typed nodes returned');
    assert.ok(payload.matched_types.some((t) => t.name === 'a-svc'));
    assert.ok(payload.hint.includes('matched_types') || payload.hint.includes('type'));
    assert.ok(payload.entities.every((e) => e.id.startsWith('a-svc:')));
    assert.ok(!payload.entities.some((e) => e.id.startsWith('a-com:')));
  });

  it('search_entities zero-hit with no type match returns empty entities without matched_types', async () => {
    const body = await callTool('search_entities', { query: 'zzz-qwerty-nothing', server_id: 1, bank_id: 'test-type-fallback' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 0);
    assert.equal(payload.matched_types, undefined);
  });

  it('search_entities true zero-hit carries a concept-question hint steering to ask_initial, not deep ask', async () => {
    const body = await callTool('search_entities', { query: 'service element', server_id: 1, bank_id: 'test-type-fallback' });
    const payload = JSON.parse(body.result.content[0].text);
    // 'service element' matches the a-svc type description → typed fallback, not the concept hint
    assert.ok(payload.matched_types, 'serviceelement should hit the a-svc type');
    const body2 = await callTool('search_entities', { query: 'zzz concept', server_id: 1, bank_id: 'test-type-fallback' });
    const payload2 = JSON.parse(body2.result.content[0].text);
    assert.equal(payload2.count, 0);
    assert.equal(payload2.matched_types, undefined);
    assert.match(payload2.hint ?? '', /ask_initial/);
    assert.match(payload2.hint ?? '', /concept/);
  });

  it('ask_initial returns a trimmed memory probe (table + aligned memories) from recall', async () => {
    const body = await callTool('ask_initial', { question: 'what do we store about acmecore?', server_id: stubServerId, bank_id: 'main' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(body.result.isError, undefined);
    assert.equal(payload.row_count, 2);
    assert.deepEqual(payload.memories.map((m) => m.id), ['mem-aaa', 'mem-bbb']);
    assert.ok(typeof payload.table === 'string' && payload.table.includes('full summary text'));
    assert.match(payload.read_via_hint, /get_memory/);
    assert.match(payload.note, /discovery probe/);
    // pinned small: source-facts section must NOT be in the probe table
    assert.ok(!payload.table.includes('fact text'));
  });

  it('ask_initial surfaces upstream errors as tool errors', async () => {
    const body = await callTool('ask_initial', { question: 'x', server_id: 999999, bank_id: 'x' });
    assert.equal(body.result.isError, true);
  });

  it('search_edges matches edge label/type/endpoint by OR tokens, case-insensitive', async () => {
    upsertNode(db, 1, 'test-edge-search', 'sys:PAY-001', ['System'], { display_name: 'Payment Gateway' });
    upsertNode(db, 1, 'test-edge-search', 'sys:LED-002', ['System'], { display_name: 'Ledger' });
    upsertNode(db, 1, 'test-edge-search', 'sys:WEB-003', ['System'], { display_name: 'Webhook Service' });
    upsertEdge(db, 1, 'test-edge-search', 'e-1', 'sys:PAY-001', 'sys:LED-002', 'syncs', { label: 'Sync ledger entries' });
    upsertEdge(db, 1, 'test-edge-search', 'e-2', 'sys:WEB-003', 'sys:PAY-001', 'notifies', { label: 'Webhook callback' });

    // single token via label, different case ('webhook' also matches the e-2 endpoint id sys:WEB-003)
    let body = await callTool('search_edges', { query: 'WEBHOOK', server_id: 1, bank_id: 'test-edge-search' });
    let payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.count >= 1);
    assert.ok(payload.edges.some((e) => e.id === 'e-2'));
    const e2 = payload.edges.find((e) => e.id === 'e-2');
    assert.equal(e2.label, 'Webhook callback');
    assert.equal(e2.type, 'notifies');
    assert.equal(e2.source, 'sys:WEB-003');

    // multi-word OR across label/type: 'ledger' hits e-1 label, 'notifies' hits e-2 type
    body = await callTool('search_edges', { query: 'ledger notifies', server_id: 1, bank_id: 'test-edge-search' });
    payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 2);

    // endpoint id fragment matches too
    body = await callTool('search_edges', { query: 'LED-002', server_id: 1, bank_id: 'test-edge-search' });
    payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 1);
    assert.equal(payload.edges[0].id, 'e-1');
  });

  it('search_edges edge_types filter restricts kinds and drops unknown names', async () => {
    const body = await callTool('search_edges', { query: 'sys:', server_id: 1, bank_id: 'test-edge-search', edge_types: ['syncs', 'bogus-type'] });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.count >= 1);
    assert.ok(payload.edges.every((e) => e.type === 'syncs'));
  });

  it('search_edges zero-hit carries steering hint, detail=full adds evidence/synthesis', async () => {
    let body = await callTool('search_edges', { query: 'zzz-no-such-edge', server_id: 1, bank_id: 'test-edge-search' });
    let payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 0);
    assert.match(payload.hint ?? '', /search_entities/);

    upsertEdge(db, 1, 'test-edge-search', 'e-3', 'sys:PAY-001', 'sys:WEB-003', 'syncs', {
      label: 'Sync webhook receipts',
      evidence: ['mem-1'],
      provenance: { model_refs: [{ model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', ext_id: 'edge-ctx-e-3', content_hash: 'h', attached_at: '2026-01-01' }] },
    });
    body = await callTool('search_edges', { query: 'receipts', server_id: 1, bank_id: 'test-edge-search', detail: 'full' });
    payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 1);
    assert.deepEqual(payload.edges[0].evidence, ['mem-1']);
    assert.equal(payload.edges[0].synthesis[0].ext_id, 'edge-ctx-e-3');
  });

  it('get_entity_graph trims node/edge properties (no bulk provenance, no edge detail prose; keeps enriched synthesis pointers + evidence)', async () => {
    upsertNode(db, 1, 'test-trim', 'sys:TRM-001', ['System'], {
      display_name: 'Trim Me', aliases: ['trimmer'],
      provenance: { source: 'hindsight', model_refs: [{ model_ext_id: 'entity-summary-{entity-id}', model_ext_id: 'entity-summary-{entity-id}', ext_id: 'entity-summary-sys:TRM-001', content_hash: 'abc', attached_at: '2026-01-01' }] },
      internal_bulk: 'should-not-appear',
    });
    upsertNode(db, 1, 'test-trim', 'sys:TRM-002', ['System'], { display_name: 'Target' });
    upsertEdge(db, 1, 'test-trim', 'e-trm', 'sys:TRM-001', 'sys:TRM-002', 'sends', {
      label: 'flow label', protocol: 'HTTPS', detail: 'LONG PROSE SHOULD BE DROPPED ' + 'x'.repeat(500),
      evidence: ['mem-1'], provenance: { source: 'contextual-graph', model_refs: [{ model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', ext_id: 'edge-ctx-sys:TRM-001|sys:TRM-002', content_hash: 'zzz' }] },
    });
    const body = await callTool('get_entity_graph', { entity: 'trim me', server_id: 1, bank_id: 'test-trim', depth: 1, detail: 'with_graph', limit: 10 });
    const text = body.result.content[0].text;
    const p = JSON.parse(text);
    assert.ok(p.count >= 1);
    const node = p.nodes.find((n) => n.id === 'sys:TRM-001');
    assert.deepEqual(node.properties.synthesis.map((s) => s.ext_id), ['entity-summary-sys:TRM-001']);
    assert.equal(node.properties.synthesis[0].model_ext_id, 'entity-summary-{entity-id}');
    assert.ok(node.properties.synthesis[0].description, 'synthesis pointer carries template description');
    assert.ok(!('provenance' in node.properties));
    assert.ok(!('internal_bulk' in node.properties));
    assert.equal(node.properties.aliases[0], 'trimmer');
    const edge = p.edges.find((e) => e.id === 'e-trm');
    assert.ok(edge, 'edge present');
    assert.equal(edge.properties.label, 'flow label');
    assert.equal(edge.properties.protocol, 'HTTPS');
    assert.deepEqual(edge.properties.evidence, ['mem-1']);
    assert.deepEqual(edge.properties.synthesis.map((s) => s.ext_id), ['edge-ctx-sys:TRM-001|sys:TRM-002']);
    assert.equal(edge.properties.synthesis[0].model_ext_id, 'edge-ctx-{source-id}|{target-id}');
    assert.ok(!('detail' in edge.properties), 'long prose dropped');
    assert.ok(!('provenance' in edge.properties), 'bulk provenance dropped');
    assert.ok(!text.includes('LONG PROSE'), 'prose must not appear anywhere in the payload');
    assert.ok(text.length < 4000, `trimmed payload should be small, got ${text.length}`);
  });

  it('get_entity_graph detail=skeleton returns only weighted skeleton edges, sorted desc, honoring min_weight', async () => {
    upsertNode(db, 1, 'test-skel', 'sys:SK-001', ['System'], { display_name: 'Skel One' });
    upsertNode(db, 1, 'test-skel', 'sys:SK-002', ['System'], { display_name: 'Skel Two' });
    upsertNode(db, 1, 'test-skel', 'sys:SK-003', ['System'], { display_name: 'Skel Three' });
    // weighted skeleton (hindsight) edges
    upsertEdge(db, 1, 'test-skel', 'hindsight-sk1-sk2', 'sys:SK-001', 'sys:SK-002', null, { weight: 62 });
    upsertEdge(db, 1, 'test-skel', 'hindsight-sk1-sk3', 'sys:SK-001', 'sys:SK-003', null, { weight: 7 });
    // typed canonical edge (no weight) — must NOT appear in skeleton detail
    upsertEdge(db, 1, 'test-skel', 'edge-ctx-sk2-sk3', 'sys:SK-002', 'sys:SK-003', 'sends', {
      label: 'typed', provenance: { model_refs: [{ ext_id: 'edge-ctx-sys:SK-002|sys:SK-003' }] },
    });

    const body = await callTool('get_entity_graph', { entity: 'skel one', server_id: 1, bank_id: 'test-skel', depth: 1, detail: 'skeleton', limit: 10 });
    const p = JSON.parse(body.result.content[0].text);
    assert.equal(p.detail, 'skeleton');
    assert.equal(p.edge_count, 2);
    const ids = p.edges.map((e) => e.id);
    assert.deepEqual(ids, ['hindsight-sk1-sk2', 'hindsight-sk1-sk3'], 'sorted by weight desc');
    assert.deepEqual(p.edges.map((e) => e.properties.weight), [62, 7]);
    assert.ok(!ids.includes('edge-ctx-sk2-sk3'), 'typed edges excluded from skeleton');

    const body5 = await callTool('get_entity_graph', { entity: 'skel one', server_id: 1, bank_id: 'test-skel', depth: 1, detail: 'skeleton', min_weight: 10, limit: 10 });
    const p5 = JSON.parse(body5.result.content[0].text);
    assert.equal(p5.edge_count, 1);
    assert.equal(p5.edges[0].id, 'hindsight-sk1-sk2');
    assert.equal(p5.min_weight, 10);

    // with_graph still returns everything
    const bodyG = await callTool('get_entity_graph', { entity: 'skel one', server_id: 1, bank_id: 'test-skel', depth: 1, detail: 'with_graph', limit: 10 });
    const pG = JSON.parse(bodyG.result.content[0].text);
    assert.equal(pG.edge_count, 3);
  });

  it('find_paths hops carry enriched synthesis patch pointers from edge provenance', async () => {
    upsertNode(db, 1, 'test-paths', 'sys:P-001', ['System'], { display_name: 'P1' });
    upsertNode(db, 1, 'test-paths', 'sys:P-002', ['System'], { display_name: 'P2' });
    upsertEdge(db, 1, 'test-paths', 'e-p12', 'sys:P-001', 'sys:P-002', 'sends', {
      label: 'l', evidence: ['m1'],
      provenance: { source: 'contextual-graph', model_refs: [{ model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', ext_id: 'edge-ctx-sys:P-001|sys:P-002' }] },
    });
    const body = await callTool('find_paths', { from: 'P1', to: 'P2', server_id: 1, bank_id: 'test-paths' });
    const p = JSON.parse(body.result.content[0].text);
    assert.equal(p.count, 1);
    assert.deepEqual(p.paths[0].hops[0].synthesis.map((s) => s.ext_id), ['edge-ctx-sys:P-001|sys:P-002']);
    assert.equal(p.paths[0].hops[0].synthesis[0].model_ext_id, 'edge-ctx-{source-id}|{target-id}');
    assert.deepEqual(p.paths[0].hops[0].evidence, ['m1']);
  });

  it('find_paths mode=longest returns the longest simple path first; direction=any traverses against arrows', async () => {
    // A -> B -> D (2 hops) and A -> C -> E -> D (3 hops); D -> A (reverse edge)
    upsertNode(db, 1, 'test-paths-long', 'sys:A-001', ['System'], { display_name: 'A' });
    upsertNode(db, 1, 'test-paths-long', 'sys:B-001', ['System'], { display_name: 'B' });
    upsertNode(db, 1, 'test-paths-long', 'sys:C-001', ['System'], { display_name: 'C' });
    upsertNode(db, 1, 'test-paths-long', 'sys:D-001', ['System'], { display_name: 'D' });
    upsertNode(db, 1, 'test-paths-long', 'sys:E-001', ['System'], { display_name: 'E' });
    upsertEdge(db, 1, 'test-paths-long', 'e-ab', 'sys:A-001', 'sys:B-001', 'sends', {});
    upsertEdge(db, 1, 'test-paths-long', 'e-bd', 'sys:B-001', 'sys:D-001', 'sends', {});
    upsertEdge(db, 1, 'test-paths-long', 'e-ac', 'sys:A-001', 'sys:C-001', 'sends', {});
    upsertEdge(db, 1, 'test-paths-long', 'e-ce', 'sys:C-001', 'sys:E-001', 'sends', {});
    upsertEdge(db, 1, 'test-paths-long', 'e-ed', 'sys:E-001', 'sys:D-001', 'sends', {});
    upsertEdge(db, 1, 'test-paths-long', 'e-da', 'sys:D-001', 'sys:A-001', 'sends', {});

    const longest = await callTool('find_paths', { from: 'A', to: 'D', mode: 'longest', max_depth: 4, max_paths: 10, server_id: 1, bank_id: 'test-paths-long' });
    const lp = JSON.parse(longest.result.content[0].text);
    assert.equal(lp.mode, 'longest');
    assert.ok(lp.count >= 1);
    assert.equal(lp.paths[0].length, 3);
    assert.deepEqual(lp.paths[0].hops.map((h) => h.edge_id), ['e-ac', 'e-ce', 'e-ed']);

    // direction=any uses the reversed D->A edge: from A to D, "any" allows A->D via reversed e-da? e-da is D->A, reversed means A->D directly
    const anyDir = await callTool('find_paths', { from: 'A', to: 'D', direction: 'any', max_depth: 4, max_paths: 10, server_id: 1, bank_id: 'test-paths-long' });
    const ap = JSON.parse(anyDir.result.content[0].text);
    assert.ok(ap.paths.some((p) => p.length === 1 && p.hops[0].edge_id === 'e-da'), 'direction=any should find the 1-hop reversed e-da');

    // default shortest stays cheapest-first
    const shortest = await callTool('find_paths', { from: 'A', to: 'D', server_id: 1, bank_id: 'test-paths-long' });
    const sp = JSON.parse(shortest.result.content[0].text);
    assert.equal(sp.mode, 'shortest');
    assert.equal(sp.paths[0].length, 2);
  });

  it('common_links returns shared neighbors between two entities', async () => {
    // X -> M, Y -> M, X -> Z (Z not shared). NOTE: use id fragments — single-letter
    // name fragments substring-match the "System" label of every node.
    upsertNode(db, 1, 'test-common', 'sys:X-001', ['System'], { display_name: 'X' });
    upsertNode(db, 1, 'test-common', 'sys:Y-001', ['System'], { display_name: 'Y' });
    upsertNode(db, 1, 'test-common', 'sys:M-001', ['System'], { display_name: 'M' });
    upsertNode(db, 1, 'test-common', 'sys:Z-001', ['System'], { display_name: 'Z' });
    upsertEdge(db, 1, 'test-common', 'e-xm', 'sys:X-001', 'sys:M-001', 'sends', {});
    upsertEdge(db, 1, 'test-common', 'e-ym', 'sys:Y-001', 'sys:M-001', 'sends', {});
    upsertEdge(db, 1, 'test-common', 'e-xz', 'sys:X-001', 'sys:Z-001', 'sends', {});
    const body = await callTool('common_links', { from: 'sys:X-001', to: 'sys:Y-001', server_id: 1, bank_id: 'test-common' });
    const p = JSON.parse(body.result.content[0].text);
    assert.equal(p.total_shared, 1);
    assert.equal(p.shared[0].id, 'sys:M-001');
    assert.equal(p.shared[0].name, 'M');
  });

  it('graph_stats ranks nodes by degree and breaks down by edge type; entity= gives one node', async () => {
    upsertNode(db, 1, 'test-stats', 'sys:H-001', ['System'], { display_name: 'Hub' });
    upsertNode(db, 1, 'test-stats', 'sys:L-001', ['System'], { display_name: 'Leaf1' });
    upsertNode(db, 1, 'test-stats', 'sys:L-002', ['System'], { display_name: 'Leaf2' });
    upsertEdge(db, 1, 'test-stats', 'e-h1', 'sys:H-001', 'sys:L-001', 'sends', {});
    upsertEdge(db, 1, 'test-stats', 'e-h2', 'sys:H-001', 'sys:L-002', 'notifies', {});
    upsertEdge(db, 1, 'test-stats', 'e-l1h', 'sys:L-001', 'sys:H-001', 'syncs', {});

    const all = await callTool('graph_stats', { server_id: 1, bank_id: 'test-stats' });
    const ap = JSON.parse(all.result.content[0].text);
    assert.equal(ap.node_count, 3);
    assert.equal(ap.edge_count, 3);
    assert.equal(ap.top_by_degree[0].id, 'sys:H-001');
    assert.equal(ap.top_by_degree[0].out_degree, 2);
    assert.equal(ap.top_by_degree[0].in_degree, 1);
    assert.deepEqual(ap.top_by_degree[0].by_type, { sends: 1, notifies: 1, syncs: 1 });

    const one = await callTool('graph_stats', { entity: 'Hub', server_id: 1, bank_id: 'test-stats' });
    const op = JSON.parse(one.result.content[0].text);
    assert.equal(op.nodes.length, 1);
    assert.equal(op.nodes[0].total_degree, 3);
  });

  it('get_entity_graph queries the local graph and returns empty + hint for unknown entity', async () => {
    const body = await callTool('get_entity_graph', { entity: 'definitely-no-such-entity-xyz', server_id: 999999, bank_id: 'x' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 0);
    assert.match(payload.hint ?? '', /search_entities/);
  });

  it('find_paths returns empty + hint when from/to do not resolve locally', async () => {
    const body = await callTool('find_paths', { from: 'no-such-a-xyz', to: 'no-such-b-xyz', server_id: 999999, bank_id: 'x' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.count, 0);
    assert.ok(Array.isArray(payload.paths));
    assert.match(payload.hint ?? '', /search_entities/);
  });

  it('list_edge_types and list_entity_types return catalogs (local, no Hindsight)', async () => {
    const e = await callTool('list_edge_types');
    const ep = JSON.parse(e.result.content[0].text);
    assert.ok(Array.isArray(ep.edge_types));
    assert.ok(ep.count >= 1);
    assert.ok(ep.edge_types.every((t) => typeof t.name === 'string'));

    const t = await callTool('list_entity_types');
    const tp = JSON.parse(t.result.content[0].text);
    assert.ok(Array.isArray(tp.entity_types));
    assert.ok(tp.count >= 1);
  });

  it('list_mental_models is removed; list_context_artifacts is local and listed', async () => {
    const res = await mcpHandler.fetch(mcpRequest('tools/list'));
    const names = (await res.json()).result.tools.map((t) => t.name);
    assert.ok(!names.includes('list_mental_models'));
    assert.ok(names.includes('list_context_artifacts'));
    // local-only: unreachable scope just has no artifacts (not an error)
    const body = await callTool('list_context_artifacts', { server_id: 999999, bank_id: 'x' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(body.result.isError, undefined);
    assert.ok(Array.isArray(payload.artifacts));
  });

  it('list_context_artifacts scopes by entity via the graph and orders by kind priority', async () => {
    // seed a graph node + a linked synthesis under the default test scope (server 1)
    upsertNode(db, 1, 'test-artifacts', 'sys:PAY-001', ['System'], { display_name: 'Payment Gateway' });
    const { createMentalModel } = await import('../src/db/crud/mental-models.js');
    createMentalModel(db, { mm_ext_id: 'entity-summary-sys:PAY-001', mm_name: 'Entity summary: Payment Gateway', mm_is_template: 'false' });
    const body = await callTool('list_context_artifacts', { entities: ['paygw', 'payment'], server_id: 1, bank_id: 'test-artifacts', kinds: ['synthesis'] });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(Array.isArray(payload.resolved_entities));
    assert.ok(payload.resolved_entities.includes('sys:PAY-001'));
    assert.ok(payload.artifacts.some((a) => a.kind === 'synthesis' && a.id === 'entity-summary-sys:PAY-001'));
    // kind priority: synthesis sorts before other kinds
    const kinds = payload.artifacts.map((a) => a.kind);
    const order = { synthesis: 0, query_result: 1, view: 2, curated_page: 3 };
    const sorted = [...kinds].sort((a, b) => order[a] - order[b]);
    assert.deepEqual(kinds, sorted);
  });

  it('search_content runs the Hindsight hybrid mental-model search with the given free-text query', async () => {
    const body = await callTool('search_content', {
      query: 'refund policy', limit: 5, server_id: stubServerId, bank_id: 'test-search-content',
    });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(lastSearchQ, 'refund policy');
    assert.equal(lastSearchLimit, '5');
    assert.equal(payload.count, 2);
    assert.equal(payload.total, 2);
    const refund = payload.results.find((r) => r.id === 'mm-refund-policy');
    assert.equal(refund.score, 0.91);
    assert.match(payload.converge_via_hint, /list_context_artifacts models=/);
  });

  it('search_content surfaces upstream errors as tool errors', async () => {
    const body = await callTool('search_content', { query: 'x', server_id: 999999, bank_id: 'x' });
    assert.equal(body.result.isError, true);
  });

  it('list_context_artifacts models= merges bank-side mental models as hindsight synthesis rows', async () => {
    const body = await callTool('list_context_artifacts', {
      server_id: stubServerId, bank_id: 'test-models-merge', kinds: ['synthesis'],
      models: ['mm-refund-policy', 'mm-logistics'],
    });
    const payload = JSON.parse(body.result.content[0].text);
    assert.deepEqual(payload.models, { requested: 2, merged: 2 });
    const hits = payload.artifacts.filter((a) => a.content_location === 'hindsight');
    assert.equal(hits.length, 2);
    assert.ok(hits.every((a) => a.kind === 'synthesis' && a.scope === null && a.read_via?.startsWith('get_context_artifact artifact_id=')));
    assert.ok(hits.some((a) => a.id === 'mm-refund-policy' && a.tags.includes('policy')));
  });

  it('list_context_artifacts models= with scope filter drops bank-side rows (scope=null never matches)', async () => {
    const body = await callTool('list_context_artifacts', {
      server_id: stubServerId, bank_id: 'test-models-merge', kinds: ['synthesis'], scope: 'node', models: ['mm-refund-policy'],
    });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.artifacts.every((a) => a.content_location !== 'hindsight'));
    assert.equal(payload.models.merged, 1); // fetched, but filtered out by scope
  });

  it('list_context_artifacts without models= is purely local (no search/merge block)', async () => {
    const before = lastSearchQ;
    const body = await callTool('list_context_artifacts', { server_id: stubServerId, bank_id: 'test-models-merge', kinds: ['synthesis'] });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.models, undefined);
    assert.ok(payload.artifacts.every((a) => a.content_location !== 'hindsight'));
    assert.equal(lastSearchQ, before); // no bank search call made
  });

  it('list_context_artifacts models= with an unknown id reports models.error but does not fail', async () => {
    const body = await callTool('list_context_artifacts', {
      server_id: stubServerId, bank_id: 'test-models-merge', kinds: ['synthesis'], models: ['mm-nope', 'mm-logistics'],
    });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(body.result.isError, undefined);
    assert.equal(payload.models.merged, 1);
    assert.ok(typeof payload.models.error === 'string');
    assert.ok(payload.artifacts.some((a) => a.id === 'mm-logistics' && a.content_location === 'hindsight'));
  });

  it('list_context_artifacts matches syntheses via node provenance.model_refs, not just ext_id pattern', async () => {
    // regression: derived syntheses are linked via properties.provenance.model_refs[].ext_id;
    // an ext_id that does NOT follow the entity-summary-{id} pattern must still match
    upsertNode(db, 1, 'test-artifacts', 'a-com:COM-AAS', ['Application Component'], {
      display_name: 'Widget Service',
      provenance: { source: 'contextual-graph', model_refs: [{ model_ext_id: 'entity-summary-{entity-id}', model_ext_id: 'entity-summary-{entity-id}', ext_id: 'custom-summary-777', scope: 'node' }] },
    });
    const { createMentalModel } = await import('../src/db/crud/mental-models.js');
    createMentalModel(db, { mm_ext_id: 'custom-summary-777', mm_name: 'Entity summary: Widget Service', mm_is_template: 'false' });
    const body = await callTool('list_context_artifacts', { entities: ['widget'], server_id: 1, bank_id: 'test-artifacts', kinds: ['synthesis'] });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.resolved_entities.includes('a-com:COM-AAS'));
    const hit = payload.artifacts.find((a) => a.kind === 'synthesis' && a.id === 'custom-summary-777');
    assert.ok(hit, 'synthesis linked via provenance.model_refs should be returned');
    if(!hit.entity_links.includes('a-com:com-aas')) console.error('DBG links=',JSON.stringify(hit.entity_links),'id=',payload.resolved_entities);
    assert.ok(hit.entity_links.length > 0, 'synthesis should link to its source node');
  });

  it('list_context_artifacts lists provenance-only syntheses (no local mental_models row) when entity-scoped', async () => {
    // live-dev01 case: derived syntheses exist only in Hindsight; the local mental_models
    // table holds templates only. Entity-scoped listing must still surface them from the
    // graph node's provenance.model_refs.
    upsertNode(db, 1, 'test-artifacts', 'a-com:COM-AAT', ['Application Component'], {
      display_name: 'Hindsight Only',
      provenance: { source: 'hindsight', model_refs: [{ model_ext_id: 'entity-summary-{entity-id}', model_ext_id: 'entity-summary-{entity-id}', ext_id: 'entity-summary-a-com:COM-AAT', scope: { node_id: 'a-com:COM-AAT' } }] },
    });
    const body = await callTool('list_context_artifacts', { entities: ['hindsight only'], server_id: 1, bank_id: 'test-artifacts', kinds: ['synthesis'] });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.resolved_entities.includes('a-com:COM-AAT'));
    const hit = payload.artifacts.find((a) => a.kind === 'synthesis' && a.id === 'entity-summary-a-com:COM-AAT');
    assert.ok(hit, 'provenance-only synthesis should be listed');
    assert.equal(hit.content_location, 'hindsight');
    assert.ok(hit.entity_links.includes('a-com:COM-AAT'));
  });

  it('list_context_artifacts surfaces edge syntheses (edge-ctx) touching a matched node', async () => {
    upsertNode(db, 1, 'test-artifacts', 'a-com:COM-AAU', ['Application Component'], { display_name: 'Edge Target' });
    upsertNode(db, 1, 'test-artifacts', 'svc:SVC-AAO', ['Service'], { display_name: 'Other Service' });
    upsertEdge(db, 1, 'test-artifacts', 'e-com999-svc999', 'a-com:COM-AAU', 'svc:SVC-AAO', 'sends', {
      provenance: { source: 'contextual-graph', model_refs: [{ model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', ext_id: 'edge-ctx-a-com:COM-AAU|svc:SVC-AAO', scope: { edge_id: 'e-com999-svc999' } }] },
    });
    const body = await callTool('list_context_artifacts', { entities: ['edge target'], server_id: 1, bank_id: 'test-artifacts', kinds: ['synthesis'] });
    const payload = JSON.parse(body.result.content[0].text);
    const hit = payload.artifacts.find((a) => a.id === 'edge-ctx-a-com:COM-AAU|svc:SVC-AAO');
    assert.ok(hit, 'edge synthesis should be listed when an endpoint node matches');
    assert.equal(hit.edge_id, 'e-com999-svc999');
    assert.ok(hit.entity_links.includes('a-com:COM-AAU'));
  });

  it('list_context_artifacts matches a synthesis whose ext_id embeds a colon-bearing node id (entity-summary-a-com:COM-AAB)', async () => {
    // regression: ext_id.endsWith('-a-com:COM-AAB') is true but includes() against the
    // ext_id fails when the node id contains ':' — the ext_id pattern must be matched exactly
    upsertNode(db, 1, 'test-artifacts', 'a-com:COM-AAB', ['Application Component'], { display_name: 'AcmeCore' });
    const { createMentalModel } = await import('../src/db/crud/mental-models.js');
    createMentalModel(db, { mm_ext_id: 'entity-summary-a-com:COM-AAB', mm_name: 'Entity summary: AcmeCore', mm_is_template: 'false' });
    const body = await callTool('list_context_artifacts', { entities: ['a-com:COM-AAB'], server_id: 1, bank_id: 'test-artifacts', kinds: ['synthesis'] });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.resolved_entities.includes('a-com:COM-AAB'));
    assert.ok(payload.artifacts.some((a) => a.kind === 'synthesis' && a.id === 'entity-summary-a-com:COM-AAB'));
  });

  it('list_context_artifacts drops entity-scoped views with no matching graph nodes (incl. empty/unparseable view_graph)', async () => {
    // regression: a view whose view_graph is empty or unparseable was previously kept for
    // EVERY entity query; only views touching a matched node should be entity-linked
    upsertNode(db, 1, 'test-artifacts', 'svc:VIEW-001', ['Service'], { display_name: 'View Target' });
    const { createView } = await import('../src/db/crud/views.js');
    createView(db, { server_id: 1, bank_id: 'test-artifacts', name: 'Linked view', view_id: 'view-lnk', graph: { nodes: [{ id: 'svc:VIEW-001' }], edges: [] } });
    createView(db, { server_id: 1, bank_id: 'test-artifacts', name: 'Unlinked view', view_id: 'view-unl', graph: { nodes: [{ id: 'svc:OTHER-999' }], edges: [] } });
    createView(db, { server_id: 1, bank_id: 'test-artifacts', name: 'Empty view', view_id: 'view-empty', graph: { nodes: [], edges: [] } });
    const body = await callTool('list_context_artifacts', { entities: ['view target'], server_id: 1, bank_id: 'test-artifacts', kinds: ['view'] });
    const payload = JSON.parse(body.result.content[0].text);
    assert.ok(payload.resolved_entities.includes('svc:VIEW-001'));
    const ids = payload.artifacts.map((a) => a.id);
    assert.ok(ids.includes('view:view-lnk'), 'view touching the matched node should be listed');
    assert.ok(!ids.includes('view:view-unl'), 'view with no matching nodes should be dropped');
    assert.ok(!ids.includes('view:view-empty'), 'view with empty graph should be dropped when entity-scoped');
    // unscoped listing still returns all three
    const all = await callTool('list_context_artifacts', { server_id: 1, bank_id: 'test-artifacts', kinds: ['view'] });
    const allIds = JSON.parse(all.result.content[0].text).artifacts.map((a) => a.id);
    assert.ok(allIds.includes('view:view-lnk') && allIds.includes('view:view-unl') && allIds.includes('view:view-empty'));
  });

  it('get_mental_model is removed; get_context_artifact replaces it (synthesis path errors for unreachable server id)', async () => {
    const res = await mcpHandler.fetch(mcpRequest('tools/list'));
    const names = (await res.json()).result.tools.map((t) => t.name);
    assert.ok(!names.includes('get_mental_model'));
    assert.ok(names.includes('get_context_artifact'));
    const body = await callTool('get_context_artifact', { artifact_id: 'mm-1', server_id: 999999, bank_id: 'x' });
    assert.equal(body.result.isError, true);
  });

  it('get_context_artifact reads a query_result artifact (rstep) envelope locally', async () => {
    const { createSession, createStep, updateStep } = await import('../src/db/crud/research.js');
    const rsId = createSession(db, { rs_title: 't', rs_bank_id: 'test-artifacts', rs_server_id: 1, rs_viewpoint_ids: [] }).data;
    const stepId = createStep(db, { rs_id: rsId, rstep_intent_text: 'what is AcmeCore', rstep_action_type: 'ask' }).data;
    updateStep(db, stepId, { rstep_envelope: { narratives: [{ narrative: 'hello' }], graph: { nodes: [], edges: [] }, tables: [], diagrams: [] }, rstep_title: 'AcmeCore overview' });
    const body = await callTool('get_context_artifact', { artifact_id: `rstep:${stepId}`, server_id: 1, bank_id: 'test-artifacts' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(body.result.isError, undefined);
    assert.equal(payload.kind, 'query_result');
    assert.equal(payload.id, `rstep:${stepId}`);
    assert.equal(payload.envelope.narratives[0].narrative, 'hello');
    // detail=metadata omits the envelope
    const meta = await callTool('get_context_artifact', { artifact_id: `rstep:${stepId}`, detail: 'metadata' });
    const metaPayload = JSON.parse(meta.result.content[0].text);
    assert.ok(!('envelope' in metaPayload));
  });

  it('get_context_artifact returns an error payload for unknown rstep/view ids', async () => {
    // the protocol layer strips isError from the JSON-RPC result; the tool's
    // error surfaces as {"error": "..."} inside content[0].text
    const body = await callTool('get_context_artifact', { artifact_id: 'rstep:99999999', server_id: 1, bank_id: 'architxt' });
    assert.ok(body.result.isError === true || JSON.parse(body.result.content[0].text).error?.includes('artifact not found'));
    const body2 = await callTool('get_context_artifact', { artifact_id: 'view:nope', server_id: 1, bank_id: 'architxt' });
    assert.ok(body2.result.isError === true || JSON.parse(body2.result.content[0].text).error?.includes('artifact not found'));
  });

  it('get_context_artifact view read exposes the stored graph incl. skeleton edges', async () => {
    const { createView } = await import('../src/db/crud/views.js');
    createView(db, {
      server_id: 1, bank_id: 'test-artifacts', name: 'Graph view', view_id: 'view-graph',
      graph: {
        nodes: [{ id: 'a-com:COM-001', ref_id: 'a-com:COM-001' }, { id: 'a-com:COM-002', ref_id: 'a-com:COM-002' }],
        edges: [
          { id: 'hindsight-a-com:COM-001-a-com:COM-002', ref_id: 'hindsight-a-com:COM-001-a-com:COM-002', source: 'a-com:COM-001', target: 'a-com:COM-002', edge_type: 'hindsight' },
          { id: 'edge-ctx-x', ref_id: 'edge-ctx-x', source: 'a-com:COM-001', target: 'a-com:COM-002', label: 'depends on' },
        ],
      },
    });
    const body = await callTool('get_context_artifact', { artifact_id: 'view:view-graph', server_id: 1, bank_id: 'test-artifacts' });
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(body.result.isError, undefined);
    assert.equal(payload.kind, 'view');
    assert.equal(payload.graph.nodes.length, 2);
    assert.equal(payload.graph.edges.length, 2);
    assert.ok(payload.graph.edges.some((e) => e.edge_type === 'hindsight' && e.ref_id.startsWith('hindsight-')), 'skeleton edge present in graph output');
    assert.ok(Array.isArray(payload.snapshots));
  });

  it('get_operation returns isError for unknown operation_id (kept for async polling)', async () => {
    const body = await callTool('get_operation', { operation_id: 'mcp-ask-does-not-exist' });
    assert.equal(body.result.isError, true);
  });

  it('get_context_artifact synthesis reads are content-only: no format arg remains, detail gains provenance', async () => {
    const body = await callTool('get_context_artifact', { artifact_id: 'mm-x', server_id: 999999, bank_id: 'x' });
    assert.equal(body.result.isError, true);
    const res = await mcpHandler.fetch(mcpRequest('tools/list'));
    const tools = (await res.json()).result.tools;
    const gca = tools.find((t) => t.name === 'get_context_artifact');
    // raw mode removed entirely — the 300KB+ payload broke MCP clients (truncation → JSON Extra data)
    assert.equal(gca.inputSchema.properties.format, undefined);
    assert.deepEqual(gca.inputSchema.properties.detail.enum, ['metadata', 'summary', 'provenance']);
    assert.match(gca.description, /no raw mode/);
  });

  it('get_memory returns isError for unreachable server id', async () => {
    const body = await callTool('get_memory', { memory_id: 'abc', server_id: 999999, bank_id: 'x' });
    assert.equal(body.result.isError, true);
  });

  it('get_chunk returns isError for unreachable server id', async () => {
    const body = await callTool('get_chunk', { chunk_id: 'c1', server_id: 999999 });
    assert.equal(body.result.isError, true);
  });

  it('resolve_memory_evidence returns isError for unreachable server id', async () => {
    const body = await callTool('resolve_memory_evidence', { memory_ids: ['m1', 'm2'], server_id: 999999, bank_id: 'x' });
    assert.equal(body.result.isError, true);
  });

  it('lists the aql://grammar resource', async () => {
    const res = await mcpHandler.fetch(mcpRequest('resources/list'));
    assert.equal(res.status, 200);
    const body = await res.json();
    const uris = (body.result.resources ?? []).map((r) => r.uri);
    assert.ok(uris.includes('aql://grammar'));
    assert.ok(uris.includes('architxt://envelope'));
  });

  it('reads the architxt://envelope resource', async () => {
    const res = await mcpHandler.fetch(mcpRequest('resources/read', { uri: 'architxt://envelope' }));
    assert.equal(res.status, 200);
    const body = await res.json();
    const text = body.result.contents[0].text;
    assert.match(text, /narratives/);
    assert.match(text, /graph/);
    assert.match(text, /tables/);
    assert.match(text, /diagrams/);
    assert.match(text, /evidence/);
    // authoring rules are derived from the shared prompt fragments
    assert.match(text, /rows.*keys must match `columns`/);
    assert.match(text, /valid Mermaid diagram type/);
    assert.match(text, /raw Mermaid source|Mermaid diagram notation/);
    assert.match(text, /section_counts/);
    assert.match(text, /SAME prompt fragments/);
    assert.match(text, /ARRAYS and may hold multiple items/);
  });

  it('reads the aql://grammar resource', async () => {
    const res = await mcpHandler.fetch(mcpRequest('resources/read', { uri: 'aql://grammar' }));
    assert.equal(res.status, 200);
    const body = await res.json();
    const text = body.result.contents[0].text;
    assert.match(text, /#graph/);
    assert.match(text, /\[\[Label \(type:id\)\]\]/);
  });

  it('lists the mermaid syntax index and one resource per diagram type', async () => {
    const res = await mcpHandler.fetch(mcpRequest('resources/list'));
    const body = await res.json();
    const uris = (body.result.resources ?? []).map((r) => r.uri);
    assert.ok(uris.includes('architxt://mermaid'));
    for (const type of MERMAID_DIAGRAM_TYPES) {
      assert.ok(uris.includes(`architxt://mermaid/${type}`), `missing architxt://mermaid/${type}`);
    }
  });

  it('serves per-type mermaid syntax identical to the shared prompt fragment', async () => {
    const res = await mcpHandler.fetch(mcpRequest('resources/read', { uri: 'architxt://mermaid/sequenceDiagram' }));
    assert.equal(res.status, 200);
    const body = await res.json();
    const text = body.result.contents[0].text;
    const fragment = loadFragment('output-format-diagram-sequence.md');
    assert.equal(text, fragment);
    assert.match(text, /sequenceDiagram/);
    assert.match(text, /A->>B: text/);
  });
});
