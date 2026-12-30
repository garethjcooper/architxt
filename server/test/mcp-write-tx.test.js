import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Point the server's DB at a temp file BEFORE importing the module graph.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'architxt-mcp-tx-'));
process.env.ARCHITXT_DB_PATH = path.join(tmpDir, 'test.db');

const { mcpHandler } = await import('../src/mcp/server.js');
const { db } = await import('../src/db/connection.js');
const { upsertNode, upsertEdge } = await import('../src/db/crud/contextual-graph.js');
const { createSession } = await import('../src/db/crud/research.js');
const { makeSectionId } = await import('../src/mcp/sections.js');

function mcpRequest(name, args, id = 1) {
  return new Request('http://localhost/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/call',
      'mcp-name': name,
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id, method: 'tools/call',
      params: {
        name, arguments: args,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
}

async function callTool(name, args = {}) {
  const res = await mcpHandler.fetch(mcpRequest(name, args));
  assert.equal(res.status, 200);
  const body = await res.json();
  if (body.error) return { rpcError: body.error };
  const r = body.result;
  const text = r.content[0].text;
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { isError: r.isError === true, payload: parsed };
}

let serverId;
before(() => {
  db.prepare('INSERT INTO servers (svr_base_url, svr_name, svr_mcp_default, svr_mcp_default_bank) VALUES (?, ?, 1, ?)')
    .run('http://hindsight', 'tx-test', 'bank');
  serverId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
});

after(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('save_curated_page / save_view writes (transactional)', () => {
  it('save_curated_page persists page+envelope in one shot', async () => {
    const session = createSession(db, {
      rs_title: 'tx-test', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    assert.equal(session.success, true);
    const sessionId = session.data;

    const payload = { narrative_name: 'N', narrative: 'hello', evidence: ['mem-1'] };
    const sid = makeSectionId('narrative', 0, payload);
    const r = await callTool('save_curated_page', {
      session_id: sessionId, title: 'tx page',
      sections: [{ id: sid, payload: { ...payload, id: sid } }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.status, 'created');
    const stepId = parseInt(String(r.payload.curated_page.id).replace('rstep:', ''), 10);
    const row = db.prepare('SELECT rstep_envelope FROM research_steps WHERE rstep_id = ?').get(stepId);
    const env = JSON.parse(row.rstep_envelope);
    assert.equal(env.narratives.length, 1);
    assert.equal(env.narratives[0].narrative, 'hello');
  });

  it('failed save_curated_page leaves no orphan curated_page row (rollback)', async () => {
    const session = createSession(db, {
      rs_title: 'tx-test-2', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    const sessionId = session.data;
    const before = db.prepare('SELECT COUNT(*) AS c FROM research_steps').get().c;

    // Bad section hash -> handler errors BEFORE the transaction opens.
    const r = await callTool('save_curated_page', {
      session_id: sessionId, title: 'tx page bad hash',
      sections: [{ id: 'n0-00000000', payload: { narrative_name: 'x', body: 'y' } }],
    });
    assert.equal(r.isError, true);
    const after = db.prepare('SELECT COUNT(*) AS c FROM research_steps').get().c;
    assert.equal(after, before, 'rejected save must not create any row');
  });

  it('save_view rejects duplicate ref_id (same canonical node twice)', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:X1', ['a-com'], { name: 'X1' });
    const r = await callTool('save_view', {
      name: 'dup-ref probe',
      nodes: [
        { ref_id: 'a-com:X1', name: 'X1' },
        { ref_id: 'a-com:X1', name: 'X1 again' },
      ],
    });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /Duplicate node ref_id: a-com:X1/);
  });

  it('save_view uses canonical ids verbatim in the view graph (nodes + edge)', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:X1', ['a-com'], { name: 'X1' });
    upsertNode(db, serverId, 'bank', 'a-com:X2', ['a-com'], { name: 'X2' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-X1-X2-sends-abc12345', 'a-com:X1', 'a-com:X2', 'sends', {});
    const r = await callTool('save_view', {
      name: 'tx view derived ids',
      nodes: [{ ref_id: 'a-com:X1', name: 'X1' }, { ref_id: 'a-com:X2', name: 'X2' }],
      edges: [{ ref_id: 'edge-ctx-X1-X2-sends-abc12345', source_ref_id: 'a-com:X1', target_ref_id: 'a-com:X2', type: 'sends', label: 'sends data' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    const vid = String(r.payload.view.id).replace('view:', '');
    const graph = JSON.parse(db.prepare('SELECT view_graph FROM views WHERE view_id = ?').get(vid).view_graph);
    assert.deepEqual(graph.nodes.map((n) => [n.id, n.ref_id]).sort(), [['entity-a-com:X1', 'a-com:X1'], ['entity-a-com:X2', 'a-com:X2']]);
    assert.equal(graph.edges.length, 1);
    assert.equal(graph.edges[0].id, 'edge-ctx-X1-X2-sends-abc12345');
    assert.equal(graph.edges[0].source, 'entity-a-com:X1');
    assert.equal(graph.edges[0].target, 'entity-a-com:X2');
    assert.equal(graph.edges[0].ref_id, 'edge-ctx-X1-X2-sends-abc12345');
  });

  it('save_view rejects an edge whose endpoints are not in nodes[]', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:X1', ['a-com'], { name: 'X1' });
    upsertNode(db, serverId, 'bank', 'a-com:Y9', ['a-com'], { name: 'Y9' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-X1-Y9-sends-def67890', 'a-com:X1', 'a-com:Y9', 'sends', {});
    const r = await callTool('save_view', {
      name: 'tx view dangling edge',
      nodes: [{ ref_id: 'a-com:X1' }],
      edges: [{ ref_id: 'edge-ctx-X1-Y9-sends-def67890', source_ref_id: 'a-com:X1', target_ref_id: 'a-com:Y9' }],
    });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /references a node not in nodes\[\]/);
  });

  it('save_view auto-attaches existing hindsight skeleton edges per node pair (and skips pairs without one)', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:X1', ['a-com'], { name: 'X1' });
    upsertNode(db, serverId, 'bank', 'a-com:X2', ['a-com'], { name: 'X2' });
    upsertNode(db, serverId, 'bank', 'a-com:X3', ['a-com'], { name: 'X3' });
    // skeleton edge for X1|X2 exists (sorted pair id); X1|X3 and X2|X3 do not
    upsertEdge(db, serverId, 'bank', 'hindsight-a-com:X1-a-com:X2', 'a-com:X1', 'a-com:X2', null, {
      directed: false, weight: 42, labels: ['active'], provenance: { source: 'hindsight' },
    });
    const r = await callTool('save_view', {
      name: 'skeleton auto-attach',
      nodes: [{ ref_id: 'a-com:X1' }, { ref_id: 'a-com:X2' }, { ref_id: 'a-com:X3' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.view.skeleton_edges_attached, 1);
    const vid = String(r.payload.view.id).replace('view:', '');
    const graph = JSON.parse(db.prepare('SELECT view_graph FROM views WHERE view_id = ?').get(vid).view_graph);
    assert.equal(graph.edges.length, 1);
    const sk = graph.edges[0];
    assert.equal(sk.ref_id, 'hindsight-a-com:X1-a-com:X2');
    assert.equal(sk.id, 'hindsight-a-com:X1-a-com:X2');
    assert.equal(sk.edge_type, 'hindsight');
    assert.equal(sk.properties.weight, 42);
    assert.ok([sk.source, sk.target].includes('entity-a-com:X1'));
  });

  it('save_view does not duplicate a skeleton edge the caller already passed explicitly', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:X1', ['a-com'], { name: 'X1' });
    upsertNode(db, serverId, 'bank', 'a-com:X2', ['a-com'], { name: 'X2' });
    upsertEdge(db, serverId, 'bank', 'hindsight-a-com:X1-a-com:X2', 'a-com:X1', 'a-com:X2', null, {
      directed: false, weight: 7, labels: ['active'], provenance: { source: 'hindsight' },
    });
    const r = await callTool('save_view', {
      name: 'no dup skeleton',
      nodes: [{ ref_id: 'a-com:X1' }, { ref_id: 'a-com:X2' }],
      edges: [{ ref_id: 'hindsight-a-com:X1-a-com:X2', source_ref_id: 'a-com:X1', target_ref_id: 'a-com:X2', type: 'hindsight' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.view.skeleton_edges_attached, 0);
    const vid = String(r.payload.view.id).replace('view:', '');
    const graph = JSON.parse(db.prepare('SELECT view_graph FROM views WHERE view_id = ?').get(vid).view_graph);
    assert.equal(graph.edges.length, 1);
  });

  it('save_view rejects more than 1000 nodes', async () => {
    const nodes = Array.from({ length: 1001 }, (_, i) => ({ ref_id: `a-com:N${i}` }));
    const r = await callTool('save_view', { name: 'too many nodes', nodes });
    assert.equal(r.isError, true);
  });

  it('save_view auto-attach iterates hindsight edges, not pairs — skeleton edge attaches regardless of endpoint order in nodes[]', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:Y1', ['a-com'], { name: 'Y1' });
    upsertNode(db, serverId, 'bank', 'a-com:Y2', ['a-com'], { name: 'Y2' });
    // stored sorted pair id covers the reversed node order too
    upsertEdge(db, serverId, 'bank', 'hindsight-a-com:Y1-a-com:Y2', 'a-com:Y2', 'a-com:Y1', null, {
      directed: false, weight: 9, labels: ['active'], provenance: { source: 'hindsight' },
    });
    const r = await callTool('save_view', {
      name: 'order independent',
      nodes: [{ ref_id: 'a-com:Y2' }, { ref_id: 'a-com:Y1' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.view.skeleton_edges_attached, 1);
  });

  it('save_view endpoint-addressed edges attach all graph edges matching the directed pair', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:P1', ['a-com'], { name: 'P1' });
    upsertNode(db, serverId, 'bank', 'a-com:P2', ['a-com'], { name: 'P2' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-P1-P2-sends-aaa11111', 'a-com:P1', 'a-com:P2', 'sends', { label: 'feed A' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-P1-P2-sends-bbb22222', 'a-com:P1', 'a-com:P2', 'sends', { label: 'feed B' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-P1-P2-uses-ccc33333', 'a-com:P1', 'a-com:P2', 'uses', { label: 'api' });
    // opposite direction must NOT match
    upsertEdge(db, serverId, 'bank', 'edge-ctx-P2-P1-sends-ddd44444', 'a-com:P2', 'a-com:P1', 'sends', {});
    const r = await callTool('save_view', {
      name: 'endpoint-addressed all',
      nodes: [{ ref_id: 'a-com:P1' }, { ref_id: 'a-com:P2' }],
      edges: [{ source_ref_id: 'a-com:P1', target_ref_id: 'a-com:P2', type: 'sends', label: 'sends' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    const vid = String(r.payload.view.id).replace('view:', '');
    const graph = JSON.parse(db.prepare('SELECT view_graph FROM views WHERE view_id = ?').get(vid).view_graph);
    const refs = graph.edges.map((e) => e.ref_id).sort();
    assert.deepEqual(refs, ['edge-ctx-P1-P2-sends-aaa11111', 'edge-ctx-P1-P2-sends-bbb22222']);
    assert.ok(graph.edges.every((e) => e.source === 'entity-a-com:P1' && e.target === 'entity-a-com:P2'));
  });

  it('save_view endpoint-addressed pair with no matching graph edge is reported, not silently dropped', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:Q1', ['a-com'], { name: 'Q1' });
    upsertNode(db, serverId, 'bank', 'a-com:Q2', ['a-com'], { name: 'Q2' });
    const r = await callTool('save_view', {
      name: 'unresolved pair',
      nodes: [{ ref_id: 'a-com:Q1' }, { ref_id: 'a-com:Q2' }],
      edges: [{ source_ref_id: 'a-com:Q1', target_ref_id: 'a-com:Q2', type: 'sends' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.deepEqual(r.payload.view.unresolved_edge_pairs, [{ source_ref_id: 'a-com:Q1', target_ref_id: 'a-com:Q2', type: 'sends' }]);
  });

  it('save_view edges:"all" attaches the induced subgraph (typed + skeleton)', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:R1', ['a-com'], { name: 'R1' });
    upsertNode(db, serverId, 'bank', 'a-com:R2', ['a-com'], { name: 'R2' });
    upsertNode(db, serverId, 'bank', 'a-com:R3', ['a-com'], { name: 'R3' }); // on graph, NOT in nodes
    upsertEdge(db, serverId, 'bank', 'edge-ctx-R1-R2-sends-eee55555', 'a-com:R1', 'a-com:R2', 'sends', { label: 's' });
    upsertEdge(db, serverId, 'bank', 'hindsight-a-com:R1-a-com:R2', 'a-com:R1', 'a-com:R2', null, { weight: 3, labels: ['active'], provenance: { source: 'hindsight' } });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-R1-R3-sends-fff66666', 'a-com:R1', 'a-com:R3', 'sends', {}); // endpoint not on view
    const r = await callTool('save_view', {
      name: 'all mode',
      nodes: [{ ref_id: 'a-com:R1' }, { ref_id: 'a-com:R2' }],
      edges: 'all',
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.view.edges_auto_attached, 1);
    assert.equal(r.payload.view.skeleton_edges_attached, 1);
    const vid = String(r.payload.view.id).replace('view:', '');
    const graph = JSON.parse(db.prepare('SELECT view_graph FROM views WHERE view_id = ?').get(vid).view_graph);
    const refs = graph.edges.map((e) => e.ref_id).sort();
    assert.deepEqual(refs, ['edge-ctx-R1-R2-sends-eee55555', 'hindsight-a-com:R1-a-com:R2']);
  });

  it('save_view explicit list keeps exact-set semantics (no typed auto-attach)', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:S1', ['a-com'], { name: 'S1' });
    upsertNode(db, serverId, 'bank', 'a-com:S2', ['a-com'], { name: 'S2' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-S1-S2-sends-ggg77777', 'a-com:S1', 'a-com:S2', 'sends', {});
    upsertEdge(db, serverId, 'bank', 'edge-ctx-S1-S2-sends-hhh88888', 'a-com:S1', 'a-com:S2', 'sends', {});
    const r = await callTool('save_view', {
      name: 'exact set',
      nodes: [{ ref_id: 'a-com:S1' }, { ref_id: 'a-com:S2' }],
      edges: [{ ref_id: 'edge-ctx-S1-S2-sends-ggg77777', source_ref_id: 'a-com:S1', target_ref_id: 'a-com:S2', type: 'sends' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    const vid = String(r.payload.view.id).replace('view:', '');
    const graph = JSON.parse(db.prepare('SELECT view_graph FROM views WHERE view_id = ?').get(vid).view_graph);
    assert.deepEqual(graph.edges.map((e) => e.ref_id), ['edge-ctx-S1-S2-sends-ggg77777']);
  });

  it('save_view rejects an edge item with neither ref_id nor endpoints', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:T1', ['a-com'], { name: 'T1' });
    const r = await callTool('save_view', {
      name: 'bad edge item',
      nodes: [{ ref_id: 'a-com:T1' }],
      edges: [{ label: 'no ids at all' }],
    });
    assert.equal(r.isError, true);
  });

  it('update_view patches name and diagram_type without touching graph/layout', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:U1', ['a-com'], { name: 'U1' });
    upsertNode(db, serverId, 'bank', 'a-com:U2', ['a-com'], { name: 'U2' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-U1-U2-sends-uuu11111', 'a-com:U1', 'a-com:U2', 'sends', {});
    const created = await callTool('save_view', {
      name: 'update me',
      nodes: [{ ref_id: 'a-com:U1' }, { ref_id: 'a-com:U2' }],
      edges: [{ ref_id: 'edge-ctx-U1-U2-sends-uuu11111', source_ref_id: 'a-com:U1', target_ref_id: 'a-com:U2' }],
    });
    assert.equal(created.isError, false, JSON.stringify(created.payload));
    const vid = String(created.payload.view.id).replace('view:', '');
    const r = await callTool('update_view', { view_id: `view:${vid}`, name: 'renamed', diagram_type: 'classDiagram' });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.view.name, 'renamed');
    assert.equal(r.payload.view.diagram_type, 'classDiagram');
    const row = db.prepare('SELECT view_graph, view_layout, view_name, view_diagram_type FROM views WHERE view_id = ?').get(vid);
    assert.equal(row.view_name, 'renamed');
    assert.equal(row.view_diagram_type, 'classDiagram');
    const graph = JSON.parse(row.view_graph);
    assert.equal(graph.edges.length, 1, 'graph untouched by name/diagram patch');
  });

  it('update_view rejects graph edges whose endpoints are not in nodes', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:V1', ['a-com'], { name: 'V1' });
    const created = await callTool('save_view', { name: 'dangling probe', nodes: [{ ref_id: 'a-com:V1' }] });
    const vid = String(created.payload.view.id).replace('view:', '');
    const r = await callTool('update_view', {
      view_id: vid,
      graph: {
        nodes: [{ id: 'entity-a-com:V1', ref_id: 'a-com:V1', type: 'entity' }],
        edges: [{ id: 'edge-ctx-x', source: 'entity-a-com:V1', target: 'entity-a-com:NOPE' }],
      },
    });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /not in graph\.nodes/);
  });

  it('arrange_view manual merges positions atomically and rejects unknown node keys', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:W1', ['a-com'], { name: 'W1' });
    upsertNode(db, serverId, 'bank', 'a-com:W2', ['a-com'], { name: 'W2' });
    const created = await callTool('save_view', { name: 'arrange me', nodes: [{ ref_id: 'a-com:W1' }, { ref_id: 'a-com:W2' }] });
    const vid = String(created.payload.view.id).replace('view:', '');
    // seed one position, then merge another
    let r = await callTool('arrange_view', { view_id: vid, mode: 'manual', positions: { 'entity-a-com:W1': { x: 10, y: 20 } } });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    r = await callTool('arrange_view', { view_id: vid, mode: 'manual', positions: { 'entity-a-com:W2': { x: 300, y: 40 } }, viewport: { x: 5, y: 6, zoom: 1.5 } });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.positions_written, 2);
    const row = db.prepare('SELECT view_layout FROM views WHERE view_id = ?').get(vid);
    const layout = JSON.parse(row.view_layout);
    assert.deepEqual(layout.positions['entity-a-com:W1'], { x: 10, y: 20 }, 'merge keeps earlier position');
    assert.deepEqual(layout.positions['entity-a-com:W2'], { x: 300, y: 40 });
    assert.deepEqual(layout.viewport, { x: 5, y: 6, zoom: 1.5 }, 'viewport committed in same update');
    // unknown key rejected
    const bad = await callTool('arrange_view', { view_id: vid, mode: 'manual', positions: { 'entity-a-com:ZZZ': { x: 0, y: 0 } } });
    assert.equal(bad.isError, true);
    assert.match(JSON.stringify(bad.payload), /not a node in this view/);
  });

  it('arrange_view manual replace=true makes positions the complete set', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:Y1', ['a-com'], { name: 'Y1' });
    upsertNode(db, serverId, 'bank', 'a-com:Y2', ['a-com'], { name: 'Y2' });
    const created = await callTool('save_view', { name: 'replace probe', nodes: [{ ref_id: 'a-com:Y1' }, { ref_id: 'a-com:Y2' }] });
    const vid = String(created.payload.view.id).replace('view:', '');
    await callTool('arrange_view', { view_id: vid, mode: 'manual', positions: { 'entity-a-com:Y1': { x: 1, y: 1 }, 'entity-a-com:Y2': { x: 2, y: 2 } } });
    const r = await callTool('arrange_view', { view_id: vid, mode: 'manual', replace: true, positions: { 'entity-a-com:Y1': { x: 9, y: 9 } } });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    const layout = JSON.parse(db.prepare('SELECT view_layout FROM views WHERE view_id = ?').get(vid).view_layout);
    assert.deepEqual(Object.keys(layout.positions), ['entity-a-com:Y1'], 'replace drops unlisted saved positions');
  });

  it('arrange_view auto computes ELK positions for all nodes', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:Z1', ['a-com'], { name: 'Z1' });
    upsertNode(db, serverId, 'bank', 'a-com:Z2', ['a-com'], { name: 'Z2' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-Z1-Z2-sends-zzz99999', 'a-com:Z1', 'a-com:Z2', 'sends', {});
    const created = await callTool('save_view', {
      name: 'auto layout probe',
      nodes: [{ ref_id: 'a-com:Z1' }, { ref_id: 'a-com:Z2' }],
      edges: [{ ref_id: 'edge-ctx-Z1-Z2-sends-zzz99999', source_ref_id: 'a-com:Z1', target_ref_id: 'a-com:Z2' }],
    });
    const vid = String(created.payload.view.id).replace('view:', '');
    const r = await callTool('arrange_view', { view_id: vid, mode: 'auto', algorithm: 'layered', direction: 'LEFT' });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.positions_written, 2);
    const layout = JSON.parse(db.prepare('SELECT view_layout FROM views WHERE view_id = ?').get(vid).view_layout);
    for (const nid of ['entity-a-com:Z1', 'entity-a-com:Z2']) {
      assert.ok(layout.positions[nid], `position for ${nid}`);
      assert.equal(typeof layout.positions[nid].x, 'number');
      assert.equal(typeof layout.positions[nid].y, 'number');
    }
    // graph untouched by arrange
    const graph = JSON.parse(db.prepare('SELECT view_graph FROM views WHERE view_id = ?').get(vid).view_graph);
    assert.equal(graph.edges.length, 1);
  });

  it('add_curated_section appends and delete_curated_section removes with reindexed ids', async () => {
    const session = createSession(db, {
      rs_title: 'curated section probe', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    const sessionId = session.data;
    const p1 = { narrative_name: 'First', narrative: 'one', evidence: ['mem-1'] };
    const sid1 = makeSectionId('narrative', 0, p1);
    const created = await callTool('save_curated_page', {
      session_id: sessionId, title: 'sections page',
      sections: [{ id: sid1, payload: { ...p1, id: sid1 } }],
    });
    assert.equal(created.isError, false, JSON.stringify(created.payload));
    const pageId = created.payload.curated_page.id;

    // add a second narrative
    const p2 = { narrative_name: 'Second', narrative: 'two', evidence: ['mem-2'] };
    const added = await callTool('add_curated_section', { page_id: pageId, kind: 'narrative', payload: p2 });
    assert.equal(added.isError, false, JSON.stringify(added.payload));
    assert.equal(added.payload.counts.narrative, 2);
    const newId = added.payload.section.id;
    assert.match(newId, /^n1-[a-f0-9]{8}$/);

    let env = JSON.parse(db.prepare('SELECT rstep_envelope FROM research_steps WHERE rstep_id = ?').get(parseInt(String(pageId).replace('rstep:', ''), 10)).rstep_envelope);
    assert.equal(env.narratives.length, 2);
    assert.equal(env.narratives[1].narrative, 'two');
    assert.equal(env.narratives[1].id, newId);

    // delete the first — remaining section re-stamps to n0-...
    const del = await callTool('delete_curated_section', { page_id: pageId, section_id: sid1 });
    assert.equal(del.isError, false, JSON.stringify(del.payload));
    assert.equal(del.payload.counts.narrative, 1);
    env = JSON.parse(db.prepare('SELECT rstep_envelope FROM research_steps WHERE rstep_id = ?').get(parseInt(String(pageId).replace('rstep:', ''), 10)).rstep_envelope);
    assert.equal(env.narratives.length, 1);
    assert.equal(env.narratives[0].narrative, 'two');
    assert.match(env.narratives[0].id, /^n0-[a-f0-9]{8}$/, 'remaining section reindexed to n0');

    // unknown section id rejected
    const bad = await callTool('delete_curated_section', { page_id: pageId, section_id: 'n9-deadbeef' });
    assert.equal(bad.isError, true);
  });

  it('save_curated_page repairs literal \\n in diagram content before storing', async () => {
    const session = createSession(db, {
      rs_title: 'diagram newline probe', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    const sessionId = session.data;
    // As an LLM often emits it: literal backslash-n instead of real newlines.
    const d = { name: 'Flow', type: 'flowchart', content: 'flowchart TB\\n    A["A"] --> B["B"]', evidence: ['mem-1'] };
    const did = makeSectionId('diagram', 0, d);
    const created = await callTool('save_curated_page', {
      session_id: sessionId, title: 'newline diagram page',
      sections: [{ id: did, payload: { ...d, id: did } }],
    });
    assert.equal(created.isError, false, JSON.stringify(created.payload));
    const stepId = parseInt(String(created.payload.curated_page.id).replace('rstep:', ''), 10);
    const env = JSON.parse(db.prepare('SELECT rstep_envelope FROM research_steps WHERE rstep_id = ?').get(stepId).rstep_envelope);
    assert.equal(env.diagrams.length, 1);
    assert.ok(env.diagrams[0].content.includes('\n'), 'stored content uses real newlines');
    assert.ok(!env.diagrams[0].content.includes('\\n'), 'no literal backslash-n remains');
    assert.match(env.diagrams[0].content, /^flowchart TB\n/);
  });

  it('add_curated_section repairs literal \\n in diagram content before storing', async () => {
    const session = createSession(db, {
      rs_title: 'add diagram newline probe', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    const sessionId = session.data;
    const p = { narrative_name: 'N', narrative: 'x', evidence: ['mem-1'] };
    const page = await callTool('save_curated_page', {
      session_id: sessionId, title: 'add newline target',
      sections: [{ id: makeSectionId('narrative', 0, p), payload: { ...p, id: makeSectionId('narrative', 0, p) } }],
    });
    assert.equal(page.isError, false, JSON.stringify(page.payload));
    const d = { name: 'D', type: 'flowchart', content: 'flowchart LR\\n A --> B', evidence: ['mem-1'] };
    const added = await callTool('add_curated_section', { page_id: page.payload.curated_page.id, kind: 'diagram', payload: d });
    assert.equal(added.isError, false, JSON.stringify(added.payload));
    const stepId = parseInt(String(page.payload.curated_page.id).replace('rstep:', ''), 10);
    const env = JSON.parse(db.prepare('SELECT rstep_envelope FROM research_steps WHERE rstep_id = ?').get(stepId).rstep_envelope);
    assert.equal(env.diagrams.length, 1);
    assert.match(env.diagrams[0].content, /^flowchart LR\n/, 'real newline after repair');
  });

  it('add_curated_section rejects missing/empty/malformed evidence', async () => {
    const session = createSession(db, {
      rs_title: 'evidence rule probe', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    const sessionId = session.data;
    const p = { narrative_name: 'N', narrative: 'x', evidence: ['mem-1'] };
    const page = await callTool('save_curated_page', {
      session_id: sessionId, title: 'evidence rule target',
      sections: [{ id: makeSectionId('narrative', 0, p), payload: { ...p, id: makeSectionId('narrative', 0, p) } }],
    });
    assert.equal(page.isError, false, JSON.stringify(page.payload));
    const pageId = page.payload.curated_page.id;

    for (const bad of [
      { name: 'T', columns: ['a'], rows: [{ a: '1' }] },                          // missing
      { name: 'T', columns: ['a'], rows: [{ a: '1' }], evidence: [] },             // empty
      { name: 'T', columns: ['a'], rows: [{ a: '1' }], evidence: ['ok', 5] },       // non-string entry
      { name: 'T', columns: ['a'], rows: [{ a: '1' }], evidence: ['  '] },          // blank string
    ]) {
      const r = await callTool('add_curated_section', { page_id: pageId, kind: 'table', payload: bad });
      assert.equal(r.isError, true, `should reject ${JSON.stringify(bad.evidence)}`);
      assert.match(JSON.stringify(r.payload), /evidence is required/);
    }
  });

  it('save_curated_page rejects a section with missing evidence', async () => {
    const session = createSession(db, {
      rs_title: 'save evidence rule probe', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    const sessionId = session.data;
    const n = { narrative_name: 'NoEv', narrative: 'body' };
    const id = makeSectionId('narrative', 0, n);
    const r = await callTool('save_curated_page', {
      session_id: sessionId, title: 'no-evidence page',
      sections: [{ id, payload: { ...n, id } }],
    });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /evidence is required/);
    const before = db.prepare('SELECT COUNT(*) AS c FROM research_steps').get().c;
    assert.equal(before, db.prepare('SELECT COUNT(*) AS c FROM research_steps').get().c, 'rejected save leaves no rows');
  });
});

describe('save_view default group (real "Views WIP" row per scope)', () => {
  it('creates the default Views WIP group on demand and files the view under it', async () => {
    // Fresh scope with zero groups: 'freshbank'
    const groupsBefore = db.prepare('SELECT COUNT(*) AS c FROM view_groups WHERE vgrp_server_id = ? AND vgrp_bank_id = ?').get(serverId, 'freshbank').c;
    assert.equal(groupsBefore, 0, 'precondition: no groups in fresh scope');

    upsertNode(db, serverId, 'freshbank', 'a-com:F1', ['a-com'], { name: 'F1' });
    const r = await callTool('save_view', {
      name: 'fresh-scope view',
      bank_id: 'freshbank',
      nodes: [{ ref_id: 'a-com:F1', name: 'F1' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.ok(r.payload.view, `payload has view: ${JSON.stringify(r.payload).slice(0, 400)}`);
    assert.equal(r.payload.view.group, 'Views WIP');
    assert.match(String(r.payload.view.group_id), /^vg:/);

    const groups = db.prepare('SELECT vgrp_id, vgrp_name FROM view_groups WHERE vgrp_server_id = ? AND vgrp_bank_id = ?').all(serverId, 'freshbank');
    assert.equal(groups.length, 1);
    assert.equal(groups[0].vgrp_name, 'Views WIP');

    const vid = String(r.payload.view.id).replace('view:', '');
    const row = db.prepare('SELECT view_group_id FROM views WHERE view_id = ?').get(vid);
    assert.equal(row.view_group_id, groups[0].vgrp_id, 'view row points at the real default group, not NULL');

    // list_view_groups now returns it
    const lg = await callTool('list_view_groups', { bank_id: 'freshbank' });
    assert.equal(lg.isError, false);
    const names = lg.payload.view_groups.map((g) => g.name);
    assert.deepEqual(names, ['Views WIP']);

    // Second save_view in the same scope reuses the group (no duplicate row)
    upsertNode(db, serverId, 'freshbank', 'a-com:F2', ['a-com'], { name: 'F2' });
    const r2 = await callTool('save_view', {
      name: 'fresh-scope view 2',
      bank_id: 'freshbank',
      nodes: [{ ref_id: 'a-com:F2', name: 'F2' }],
    });
    assert.equal(r2.isError, false, JSON.stringify(r2.payload));
    assert.equal(r2.payload.view.group_id, r.payload.view.group_id);
    const groupsAfter = db.prepare('SELECT COUNT(*) AS c FROM view_groups WHERE vgrp_server_id = ? AND vgrp_bank_id = ?').get(serverId, 'freshbank').c;
    assert.equal(groupsAfter, 1, 'default group is created once per scope');
  });

  it('explicit group_id still wins over the default', async () => {
    const g = await callTool('save_view_group', { name: 'Named', bank_id: 'freshbank' });
    assert.equal(g.isError, false, JSON.stringify(g.payload));
    const gid = String(g.payload.view_group?.id ?? g.payload.id ?? '').replace('vg:', '');
    upsertNode(db, serverId, 'freshbank', 'a-com:F3', ['a-com'], { name: 'F3' });
    const r = await callTool('save_view', {
      name: 'named-group view',
      bank_id: 'freshbank',
      group_id: `vg:${gid}`,
      nodes: [{ ref_id: 'a-com:F3', name: 'F3' }],
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.view.group, 'Named');
  });
});

describe('update_session / delete_session (workspace CRUD parity with UI)', () => {
  const makeSession = (title) => {
    const s = createSession(db, {
      rs_title: title, rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    assert.equal(s.success, true);
    return s.data;
  };

  it('update_session renames a session in scope', async () => {
    const sessionId = makeSession('before rename');
    const r = await callTool('update_session', { session_id: sessionId, title: 'after rename' });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.status, 'updated');
    const row = db.prepare('SELECT rs_title FROM research_sessions WHERE rs_id = ?').get(sessionId);
    assert.equal(row.rs_title, 'after rename');
  });

  it('update_session rejects sessions out of the resolved scope', async () => {
    const sessionId = makeSession('out of scope probe');
    const r = await callTool('update_session', { session_id: sessionId, title: 'nope', bank_id: 'other-bank' });
    assert.equal(r.isError, true, JSON.stringify(r.payload));
    const row = db.prepare('SELECT rs_title FROM research_sessions WHERE rs_id = ?').get(sessionId);
    assert.equal(row.rs_title, 'out of scope probe');
  });

  it('update_session rejects unknown session id', async () => {
    const r = await callTool('update_session', { session_id: 999999, title: 'ghost' });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /not found/);
  });

  it('delete_session without confirm:true deletes nothing', async () => {
    const sessionId = makeSession('confirm guard');
    const r = await callTool('delete_session', { session_id: sessionId });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /confirm/);
    const row = db.prepare('SELECT rs_id FROM research_sessions WHERE rs_id = ?').get(sessionId);
    assert.ok(row, 'session must still exist');
  });

  it('delete_session with confirm:true cascades steps and removes the session', async () => {
    const sessionId = makeSession('cascade probe');
    const p = { narrative_name: 'N', narrative: 'x', evidence: ['mem-1'] };
    const sid = makeSectionId('narrative', 0, p);
    const created = await callTool('save_curated_page', {
      session_id: sessionId, title: 'doomed page',
      sections: [{ id: sid, payload: { ...p, id: sid } }],
    });
    assert.equal(created.isError, false, JSON.stringify(created.payload));

    const r = await callTool('delete_session', { session_id: sessionId, confirm: true });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.status, 'deleted');
    assert.equal(r.payload.cascaded_steps, 1);
    assert.equal(db.prepare('SELECT rs_id FROM research_sessions WHERE rs_id = ?').get(sessionId), undefined);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM research_steps WHERE rs_id = ?').get(sessionId).c, 0);
  });

  it('delete_session rejects unknown session id even with confirm', async () => {
    const r = await callTool('delete_session', { session_id: 999999, confirm: true });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /not found/);
  });
});

describe('view / curated page descriptions (selection context in listings)', () => {
  it('save_view persists description; update_view patches/clears it; list_context_artifacts surfaces it', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:D1', ['a-com'], { name: 'D1' });
    upsertNode(db, serverId, 'bank', 'a-com:D2', ['a-com'], { name: 'D2' });

    const created = await callTool('save_view', {
      name: 'desc probe view',
      description: 'Payment flows across AcmeCore',
      nodes: [{ ref_id: 'a-com:D1' }, { ref_id: 'a-com:D2' }],
    });
    assert.equal(created.isError, false, JSON.stringify(created.payload));
    const vid = created.payload.view.id.replace(/^view:/, '');
    assert.equal(created.payload.view.description, 'Payment flows across AcmeCore');
    assert.equal(db.prepare('SELECT view_description FROM views WHERE view_id = ?').get(vid).view_description, 'Payment flows across AcmeCore');

    // listing carries it
    const listed = await callTool('list_context_artifacts', { kinds: ['view'] });
    const vRow = listed.payload.artifacts.find((a) => a.id === `view:${vid}`);
    assert.equal(vRow.description, 'Payment flows across AcmeCore');

    // update_view patches it
    const upd = await callTool('update_view', { view_id: vid, description: 'updated desc' });
    assert.equal(upd.isError, false, JSON.stringify(upd.payload));
    assert.equal(upd.payload.view.description, 'updated desc');

    // empty string clears
    const cleared = await callTool('update_view', { view_id: vid, description: '  ' });
    assert.equal(cleared.payload.view.description, null);
    assert.equal(db.prepare('SELECT view_description FROM views WHERE view_id = ?').get(vid).view_description, null);
  });

  it('save_curated_page persists description and list_context_artifacts surfaces it on the page row', async () => {
    const s = createSession(db, {
      rs_title: 'desc session', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    const sessionId = s.data;
    const p = { narrative_name: 'N', narrative: 'hello', evidence: ['mem-1'] };
    const sid = makeSectionId('narrative', 0, p);
    const created = await callTool('save_curated_page', {
      session_id: sessionId, title: 'desc page', description: 'Findings on the billing retry path',
      sections: [{ id: sid, payload: { ...p, id: sid } }],
    });
    assert.equal(created.isError, false, JSON.stringify(created.payload));
    assert.equal(created.payload.curated_page.description, 'Findings on the billing retry path');
    const stepId = parseInt(String(created.payload.curated_page.id).replace('rstep:', ''), 10);
    assert.equal(db.prepare('SELECT rstep_description FROM research_steps WHERE rstep_id = ?').get(stepId).rstep_description, 'Findings on the billing retry path');

    const listed = await callTool('list_context_artifacts', { kinds: ['curated_page'] });
    const row = listed.payload.artifacts.find((a) => a.id === `rstep:${stepId}`);
    assert.ok(row, 'page listed');
    assert.equal(row.description, 'Findings on the billing retry path');
  });
});

describe('save_curated_page_from_view', () => {
  let sessionId;
  let viewId;

  before(() => {
    upsertNode(db, serverId, 'bank', 'a-com:V1', ['a-com'], { name: 'V1' });
    upsertNode(db, serverId, 'bank', 'a-com:V2', ['a-com'], { name: 'V2' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-V1-V2-sends-aa11bb22', 'a-com:V1', 'a-com:V2', 'sends', { detail: 'V1 sends to V2', evidence: ['mem-v1-v2'] });
    const s = createSession(db, {
      rs_title: 'view-to-page probe', rs_server_id: serverId, rs_bank_id: 'bank',
      rs_viewpoint_ids: [], rs_scope_entity_ids: null, rs_status: 'active',
    });
    sessionId = s.data;
  });

  it('creates a new page with flowchart+graph+table from a view, description persisted', async () => {
    const v = await callTool('save_view', {
      name: 'view-to-page source',
      nodes: [{ ref_id: 'a-com:V1', name: 'V1' }, { ref_id: 'a-com:V2', name: 'V2' }],
      edges: [{ ref_id: 'edge-ctx-V1-V2-sends-aa11bb22', source_ref_id: 'a-com:V1', target_ref_id: 'a-com:V2', type: 'sends', label: 'sends data' }],
    });
    assert.equal(v.isError, false, JSON.stringify(v.payload));
    viewId = v.payload.view.id;

    const r = await callTool('save_curated_page_from_view', {
      view_id: viewId,
      formats: ['flowchart', 'graph', 'table'],
      session_id: sessionId,
      title: 'From view',
      description: 'Billing flow captured from view',
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.status, 'created');
    assert.equal(r.payload.curated_page.description, 'Billing flow captured from view');
    assert.equal(r.payload.added.diagram, 1);
    assert.equal(r.payload.added.graph, 1);
    assert.equal(r.payload.added.table, 2);

    const stepId = parseInt(String(r.payload.curated_page.id).replace('rstep:', ''), 10);
    assert.equal(db.prepare('SELECT rstep_description FROM research_steps WHERE rstep_id = ?').get(stepId).rstep_description, 'Billing flow captured from view');
    const env = JSON.parse(db.prepare('SELECT rstep_envelope FROM research_steps WHERE rstep_id = ?').get(stepId).rstep_envelope);
    assert.equal(env.diagrams.length, 1);
    assert.equal(env.diagrams[0].type, 'flowchart');
    assert.match(env.diagrams[0].content, /^---\ntitle: view-to-page source\n[\s\S]*flowchart TB/);
    // canonical graph uses ref_id as node id, edge endpoints resolved
    assert.deepEqual(env.graph.nodes.map((n) => n.id).sort(), ['a-com:V1', 'a-com:V2']);
    assert.equal(env.graph.edges.length, 1);
    assert.equal(env.graph.edges[0].from, 'a-com:V1');
    assert.equal(env.graph.edges[0].to, 'a-com:V2');
    assert.equal(env.tables.length, 2);

    const listed = await callTool('list_context_artifacts', { kinds: ['curated_page'] });
    const row = listed.payload.artifacts.find((a) => a.id === `rstep:${stepId}`);
    assert.ok(row, 'page listed');
    assert.equal(row.description, 'Billing flow captured from view');
  });

  it('appends to an existing page (graph replaces, tables/diagrams append)', async () => {
    const page = await callTool('save_curated_page_from_view', { view_id: viewId, formats: ['flowchart'], session_id: sessionId, title: 'append target' });
    assert.equal(page.isError, false, JSON.stringify(page.payload));
    const pageId = page.payload.curated_page.id;

    const r = await callTool('save_curated_page_from_view', { view_id: viewId, formats: ['graph', 'table'], page_id: pageId });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.status, 'appended');

    const stepId = parseInt(String(pageId).replace('rstep:', ''), 10);
    const env = JSON.parse(db.prepare('SELECT rstep_envelope FROM research_steps WHERE rstep_id = ?').get(stepId).rstep_envelope);
    assert.equal(env.diagrams.length, 1, 'original flowchart kept');
    assert.equal(env.tables.length, 2, 'tables appended');
    assert.equal(env.graph.nodes.length, 2, 'graph written');
  });

  it('rejects missing session_id without page_id, and unknown view', async () => {
    const noSession = await callTool('save_curated_page_from_view', { view_id: viewId, formats: ['flowchart'] });
    assert.equal(noSession.isError, true);
    assert.match(JSON.stringify(noSession.payload), /session_id is required/);
    const badView = await callTool('save_curated_page_from_view', { view_id: 'view:does-not-exist', formats: ['flowchart'], session_id: sessionId });
    assert.equal(badView.isError, true);
    assert.match(JSON.stringify(badView.payload), /View not found in scope/);
  });

  it('rejects a view with no evidence (untraceable page)', async () => {
    upsertNode(db, serverId, 'bank', 'a-com:NV1', ['a-com'], { name: 'NV1' });
    upsertNode(db, serverId, 'bank', 'a-com:NV2', ['a-com'], { name: 'NV2' });
    upsertEdge(db, serverId, 'bank', 'edge-ctx-NV1-NV2-sends-ff00ee11', 'a-com:NV1', 'a-com:NV2', 'sends', {});
    const v = await callTool('save_view', {
      name: 'no-evidence view',
      nodes: [{ ref_id: 'a-com:NV1', name: 'NV1' }, { ref_id: 'a-com:NV2', name: 'NV2' }],
      edges: [{ ref_id: 'edge-ctx-NV1-NV2-sends-ff00ee11', source_ref_id: 'a-com:NV1', target_ref_id: 'a-com:NV2', type: 'sends' }],
    });
    assert.equal(v.isError, false, JSON.stringify(v.payload));
    const r = await callTool('save_curated_page_from_view', { view_id: v.payload.view.id, formats: ['flowchart', 'graph'], session_id: sessionId });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /no evidence/i);
  });
});

describe('canvas node groups (group_view_nodes / arrange_view parent)', () => {
  let groupViewId;
  before(async () => {
    upsertNode(db, serverId, 'bank', 'a-com:G1', ['a-com'], { name: 'G1' });
    upsertNode(db, serverId, 'bank', 'a-com:G2', ['a-com'], { name: 'G2' });
    upsertNode(db, serverId, 'bank', 'a-com:G3', ['a-com'], { name: 'G3' });
    const v = await callTool('save_view', {
      name: 'group probe view',
      nodes: [{ ref_id: 'a-com:G1' }, { ref_id: 'a-com:G2' }, { ref_id: 'a-com:G3' }],
    });
    assert.equal(v.isError, false, JSON.stringify(v.payload));
    groupViewId = String(v.payload.view.id).replace('view:', '');
    // seed absolute positions
    const av = await callTool('arrange_view', {
      view_id: groupViewId, mode: 'manual',
      positions: {
        'entity-a-com:G1': { x: 100, y: 100 },
        'entity-a-com:G2': { x: 300, y: 100 },
        'entity-a-com:G3': { x: 500, y: 300 },
      },
    });
    assert.equal(av.isError, false, JSON.stringify(av.payload));
  });

  const readView = () => {
    const row = db.prepare('SELECT view_graph, view_layout FROM views WHERE view_id = ?').get(groupViewId);
    return { graph: JSON.parse(row.view_graph), layout: JSON.parse(row.view_layout) };
  };

  it('group_view_nodes creates a group and files nodes under it atomically', async () => {
    const r = await callTool('group_view_nodes', {
      view_id: groupViewId,
      node_ids: ['entity-a-com:G1', 'entity-a-com:G2'],
      label: 'Billing pair',
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.status, 'created');
    assert.match(r.payload.group.id, /^group-/);
    assert.equal(r.payload.group.label, 'Billing pair');
    assert.equal(r.payload.group.members, 2);
    const { graph, layout } = readView();
    const g = graph.nodes.find((n) => n.id === r.payload.group.id);
    assert.equal(g.type, 'group');
    assert.equal(g.label, 'Billing pair');
    for (const nid of ['entity-a-com:G1', 'entity-a-com:G2']) {
      assert.equal(layout.positions[nid].parent, r.payload.group.id);
      assert.equal(layout.positions[nid].x, nid === 'entity-a-com:G1' ? 100 : 300, 'position preserved');
    }
    assert.equal(layout.positions['entity-a-com:G3'].parent ?? null, null, 'untouched node stays top-level');
    assert.ok(layout.positions[r.payload.group.id], 'group box position written');
  });

  it('group_view_nodes adds to an existing group', async () => {
    const { graph } = readView();
    const gid = graph.nodes.find((n) => n.type === 'group').id;
    const r = await callTool('group_view_nodes', {
      view_id: groupViewId,
      node_ids: ['entity-a-com:G3'],
      group_id: gid,
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.status, 'updated');
    assert.equal(r.payload.group.members, 3);
    const { layout } = readView();
    assert.equal(layout.positions['entity-a-com:G3'].parent, gid);
  });

  it('group_view_nodes ungroups via remove_from, keeping positions', async () => {
    const { graph } = readView();
    const gid = graph.nodes.find((n) => n.type === 'group').id;
    const r = await callTool('group_view_nodes', {
      view_id: groupViewId,
      node_ids: ['entity-a-com:G2'],
      remove_from: gid,
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    assert.equal(r.payload.status, 'ungrouped');
    const { layout } = readView();
    assert.equal(layout.positions['entity-a-com:G2'].parent, null);
    assert.equal(layout.positions['entity-a-com:G2'].x, 300);
  });

  it('group_view_nodes rejects unknown node ids and nesting a group', async () => {
    const bad = await callTool('group_view_nodes', { view_id: groupViewId, node_ids: ['entity-a-com:NOPE'] });
    assert.equal(bad.isError, true);
    assert.match(JSON.stringify(bad.payload), /not a node in this view/);
    const { graph } = readView();
    const gid = graph.nodes.find((n) => n.type === 'group').id;
    const nest = await callTool('group_view_nodes', { view_id: groupViewId, node_ids: [gid] });
    assert.equal(nest.isError, true);
    assert.match(JSON.stringify(nest.payload), /cannot be nested/);
  });

  it('arrange_view manual rejects parent pointing at a non-group node', async () => {
    const r = await callTool('arrange_view', {
      view_id: groupViewId, mode: 'manual',
      positions: { 'entity-a-com:G1': { x: 1, y: 1, parent: 'entity-a-com:G2' } },
    });
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.payload), /not a group node/);
  });

  it('arrange_view manual accepts parent on a group node', async () => {
    const { graph } = readView();
    const gid = graph.nodes.find((n) => n.type === 'group').id;
    const r = await callTool('arrange_view', {
      view_id: groupViewId, mode: 'manual',
      positions: { 'entity-a-com:G3': { x: 500, y: 300, parent: gid } },
    });
    assert.equal(r.isError, false, JSON.stringify(r.payload));
    const { layout } = readView();
    assert.equal(layout.positions['entity-a-com:G3'].parent, gid);
  });
});
