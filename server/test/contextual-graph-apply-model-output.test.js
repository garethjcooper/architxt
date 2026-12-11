import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { applyModelOutput } from '../src/services/contextual-graph/apply-model-output.js';
import { listEdges, getEdge, upsertNode } from '../src/db/crud/contextual-graph.js';
import { clearCache } from '../src/cache.js';

const __dirname = path.dirname(new URL(import.meta.url).pathname);

function makeDb() {
  clearCache();
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return db;
}

function seedServer(db) {
  db.prepare('INSERT INTO servers (svr_name, svr_base_url) VALUES (?, ?)').run('Test', 'http://hindsight');
  return db.prepare('SELECT svr_id FROM servers').get().svr_id;
}

function makeEdgeContextModel(sourceId, targetId) {
  return {
    mm_ext_id: `edge-ctx-${sourceId}|${targetId}`,
    mm_derivation_scope: 'edge',
    mm_dimension: 'sys_edge_context',
    mm_name: `Edge context ${sourceId} → ${targetId}`,
    scope: { source_id: sourceId, target_id: targetId },
  };
}

const BASE_KEYS = ['protocol', 'format', 'frequency', 'auth', 'encryption', 'directed', 'label', 'detail', 'evidence', 'updated_at', 'provenance'];

function makeTableEnvelope(rows, columns) {
  const envelope = {
    narratives: [],
    graph: { name: '', nodes: [], edges: [] },
    tables: [{
      name: 'edge-context',
      columns: columns || ['from', 'to', 'type', 'label', 'detail', 'frequency', 'evidence'],
      rows,
      evidence: [],
    }],
    diagrams: [],
  };
  return { ...envelope, raw: JSON.stringify(envelope) };
}

describe('applyModelOutput edge-context table input', () => {
  let db;
  let serverId;
  const bankId = 'bank-1';

  beforeEach(() => {
    db = makeDb();
    serverId = seedServer(db);
  });

  it('creates directed edges from table rows', async () => {
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'RatingSys', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'AcmeCore', provenance: { source: 'hindsight' } });

    const rows = [
      ['a-com:COM-AAA', 'a-com:COM-AAB', 'sends', 'Usage rating feed', 'RatingSys sends postpaid usage to AcmeCore.', '-', ['e1']],
      ['a-com:COM-AAA', 'a-com:COM-AAB', 'sends', 'Rental charges feed', 'RatingSys sends the Rental Feed to AcmeCore.', '-', ['e2']],
      ['a-com:COM-AAB', 'a-com:COM-AAA', 'sends', 'Postal address data', 'AcmeCore provides postal address data to RatingSys.', '-', ['e3']],
    ];

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');
    const output = makeTableEnvelope(rows);

    const result = await applyModelOutput(db, serverId, bankId, model, output);
    assert.equal(result.success, true, result.error);

    const edgesResult = listEdges(db, serverId, bankId, { limit: 100 });
    assert.equal(edgesResult.data.length, 3);

    const byLabel = new Map(edgesResult.data.map((e) => [e.cge_properties.label, e]));
    assert.equal(byLabel.has('Usage rating feed'), true);
    assert.equal(byLabel.has('Rental charges feed'), true);
    assert.equal(byLabel.has('Postal address data'), true);

    const usageEdge = byLabel.get('Usage rating feed');
    assert.equal(usageEdge.cge_source_id, 'a-com:COM-AAA');
    assert.equal(usageEdge.cge_target_id, 'a-com:COM-AAB');
    assert.equal(usageEdge.cge_type, 'sends');
    assert.deepEqual(Object.keys(usageEdge.cge_properties).sort(), BASE_KEYS.sort());
    assert.equal(usageEdge.cge_properties.detail, 'RatingSys sends postpaid usage to AcmeCore.');
    assert.deepEqual(usageEdge.cge_properties.evidence, ['e1']);
    assert.equal(usageEdge.cge_properties.frequency, '');
    assert.equal(usageEdge.cge_properties.protocol, '');
    assert.equal(usageEdge.cge_properties.format, '');
    assert.equal(usageEdge.cge_properties.auth, '');
    assert.equal(usageEdge.cge_properties.encryption, '');
  });

  it('re-applies deterministically: same table content replaces edges rather than duplicating', async () => {
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'RatingSys', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'AcmeCore', provenance: { source: 'hindsight' } });

    const rows = [
      ['a-com:COM-AAA', 'a-com:COM-AAB', 'sends', 'Usage rating feed', 'RatingSys sends postpaid usage to AcmeCore.', '-', ['e1']],
    ];

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');
    let output = makeTableEnvelope(rows);

    await applyModelOutput(db, serverId, bankId, model, output);
    await applyModelOutput(db, serverId, bankId, model, output);

    const edgesResult = listEdges(db, serverId, bankId, { limit: 100 });
    assert.equal(edgesResult.data.length, 1);
  });

  it('updates an edge when the detail changes in a table row', async () => {
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'RatingSys', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'AcmeCore', provenance: { source: 'hindsight' } });

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');

    await applyModelOutput(db, serverId, bankId, model, makeTableEnvelope([
      ['a-com:COM-AAA', 'a-com:COM-AAB', 'sends', 'Usage rating feed', 'Original detail.', '-', ['e1']],
    ]));

    await applyModelOutput(db, serverId, bankId, model, makeTableEnvelope([
      ['a-com:COM-AAA', 'a-com:COM-AAB', 'sends', 'Usage rating feed', 'Updated detail.', '-', ['e1', 'e2']],
    ]));

    const edgesResult = listEdges(db, serverId, bankId, { limit: 100 });
    assert.equal(edgesResult.data.length, 1);
    assert.equal(edgesResult.data[0].cge_properties.detail, 'Updated detail.');
    assert.deepEqual(edgesResult.data[0].cge_properties.evidence, ['e1', 'e2']);
  });

  it('re-applies with the same property shape as a fresh edge', async () => {
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'RatingSys', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'AcmeCore', provenance: { source: 'hindsight' } });

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');

    // First apply: model emits protocol/auth/encryption.
    await applyModelOutput(db, serverId, bankId, model, makeTableEnvelope([
      ['a-com:COM-AAA', 'a-com:COM-AAB', 'sends', 'Usage rating feed', 'RatingSys sends postpaid usage to AcmeCore.', '-', ['e1'], 'HTTPS', 'OAuth2', 'TLS1.3'],
    ], ['from', 'to', 'type', 'label', 'detail', 'frequency', 'evidence', 'protocol', 'auth', 'encryption']));

    const firstEdge = listEdges(db, serverId, bankId, { limit: 100 }).data[0];
    assert.deepEqual(Object.keys(firstEdge.cge_properties).sort(), BASE_KEYS.sort());
    assert.deepEqual(firstEdge.cge_properties.protocol, 'HTTPS');
    assert.deepEqual(firstEdge.cge_properties.auth, 'OAuth2');
    assert.deepEqual(firstEdge.cge_properties.encryption, 'TLS1.3');

    // Re-apply: same edge, but protocol/auth/encryption are now unknown ('-').
    await applyModelOutput(db, serverId, bankId, model, makeTableEnvelope([
      ['a-com:COM-AAA', 'a-com:COM-AAB', 'sends', 'Usage rating feed', 'RatingSys sends postpaid usage to AcmeCore.', '-', ['e1'], '-', '-', '-'],
    ], ['from', 'to', 'type', 'label', 'detail', 'frequency', 'evidence', 'protocol', 'auth', 'encryption']));

    const secondEdge = listEdges(db, serverId, bankId, { limit: 100 }).data[0];
    assert.equal(secondEdge.cge_id, firstEdge.cge_id);
    assert.deepEqual(Object.keys(secondEdge.cge_properties).sort(), BASE_KEYS.sort());
    assert.equal(secondEdge.cge_properties.protocol, '');
    assert.equal(secondEdge.cge_properties.auth, '');
    assert.equal(secondEdge.cge_properties.encryption, '');
  });

  it('treats a table with no valid rows as a successful no-op (well-formed envelope)', async () => {
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'RatingSys', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'AcmeCore', provenance: { source: 'hindsight' } });

    const envelope = {
      narratives: [{ narrative_name: 'aspect', narrative: 'The pair shares no structured data.', evidence: ['e1'] }],
      graph: { name: '', nodes: [], edges: [] },
      tables: [{
        name: 'edge-context',
        columns: ['x', 'y', 'z'],
        rows: [['a-com:COM-AAA', 'a-com:COM-AAB', 'sends']],
        evidence: [],
      }],
      diagrams: [],
    };
    envelope.raw = JSON.stringify(envelope);

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');
    const result = await applyModelOutput(db, serverId, bankId, model, envelope);
    assert.equal(result.success, true, result.error);
    assert.deepEqual(result.applied.edgeIds, []);

    const edges = listEdges(db, serverId, bankId, { limit: 100 }).data;
    assert.equal(edges.length, 0);
  });

  it('succeeds with narrative-only output and no table/graph rows', async () => {
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'A', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'B', provenance: { source: 'hindsight' } });

    const envelope = {
      narratives: [{ narrative_name: 'aspect', narrative: 'Narrative about the edge aspect.', evidence: ['e1'] }],
      graph: { name: '', nodes: [], edges: [] },
      tables: [{ name: 'edge-context', columns: ['from', 'to', 'type', 'label', 'detail', 'frequency', 'evidence'], rows: [], evidence: [] }],
      diagrams: [],
    };
    envelope.raw = JSON.stringify(envelope);

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');
    const result = await applyModelOutput(db, serverId, bankId, model, envelope);
    assert.equal(result.success, true, result.error);
  });

  it('still fails with NO_EDGES when the envelope is malformed (no tables/graph fields)', async () => {
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'A', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'B', provenance: { source: 'hindsight' } });

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');
    const result = await applyModelOutput(db, serverId, bankId, model, { raw: '{}' });
    assert.equal(result.success, false);
    assert.equal(result.code, 'NO_EDGES');
  });

  it('falls back to graph.edges when no tables are present', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['canonical', 'active'], { display_name: 'A', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'svc-AAD', ['canonical', 'active'], { display_name: 'B', provenance: { source: 'hindsight' } });

    const envelope = {
      narratives: [],
      graph: {
        name: '',
        nodes: [],
        edges: [{ from: 'svc-AAC', to: 'svc-AAD', type: 'sends', label: 'legacy', detail: 'legacy edge', evidence: ['e1'] }],
      },
      tables: [],
      diagrams: [],
    };
    envelope.raw = JSON.stringify(envelope);

    const model = makeEdgeContextModel('svc-AAC', 'svc-AAD');
    const result = await applyModelOutput(db, serverId, bankId, model, envelope);
    assert.equal(result.success, true);

    const edges = listEdges(db, serverId, bankId, { limit: 100 }).data;
    assert.equal(edges.length, 1);
    assert.equal(edges[0].cge_properties.label, 'legacy');
  });

  it('skips emitted edges whose endpoints are not both skeleton-imported nodes', async () => {
    // Only COM-AAA is hindsight-provenance; SVC-ORPHAN is a model-created
    // (contextual-graph) node outside the skeleton. The skeleton check runs
    // in the per-edge loop; the up-front scope check uses raw model ids, so the
    // row is chosen on the scoped pair to isolate the skeleton failure.
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'RatingSys', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-svc:SVC-ORPHAN', ['active'], { display_name: 'ArtifactSvc', provenance: { source: 'contextual-graph', inferred: 'edge-context' } });

    const rows = [
      ['a-com:COM-AAA', 'a-svc:SVC-ORPHAN', 'sends', 'orphan-target edge', 'x', '-', ['e1']],
      ['a-svc:SVC-ORPHAN', 'a-com:COM-AAA', 'sends', 'orphan-source edge', 'y', '-', ['e2']],
    ];

    // Model is scoped to the orphan pair; COM-AAA is in the skeleton but
    // SVC-ORPHAN is not, so both rows hit the skeleton guard in the edge loop.
    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-svc:SVC-ORPHAN');
    const output = makeTableEnvelope(rows);

    const result = await applyModelOutput(db, serverId, bankId, model, output);
    assert.equal(result.success, true, result.error);
    assert.equal(result.applied.skippedOutOfScope, 2);
    assert.ok(result.warnings.some((w) => w.includes('out-of-scope')));

    const edges = listEdges(db, serverId, bankId, { limit: 100 }).data;
    assert.equal(edges.length, 0);
  });

  it('applies in-scope edges and reports out-of-scope rows instead of failing wholesale', async () => {
    // Mimics the COM-024|COM-056 model emitting a COM-002->COM-024 row: the row
    // does not touch the scoped pair, so it is skipped + reported, while the
    // in-pair rows are still applied.
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'A', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'B', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAC', ['canonical', 'active'], { display_name: 'C', provenance: { source: 'hindsight' } });

    const rows = [
      ['a-com:COM-AAA', 'a-com:COM-AAB', 'sends', 'in-pair forward', 'x', '-', ['e1']],
      ['a-com:COM-AAB', 'a-com:COM-AAA', 'sends', 'in-pair reverse', 'x', '-', ['e2']],
      ['a-com:COM-AAA', 'a-com:COM-AAC', 'sends', 'neighbourhood row', 'y', '-', ['e3']],
    ];

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');
    const result = await applyModelOutput(db, serverId, bankId, model, makeTableEnvelope(rows));
    assert.equal(result.success, true, result.error);
    assert.equal(result.applied.scopeMismatches.length, 1);
    assert.deepEqual(result.applied.scopeMismatches[0].from, 'a-com:COM-AAA');
    assert.deepEqual(result.applied.scopeMismatches[0].to, 'a-com:COM-AAC');
    assert.equal(result.applied.scopeMismatches[0].scope, 'a-com:COM-AAA|a-com:COM-AAB');
    assert.ok(result.warnings.some((w) => w.includes('do not match model scope')));

    const edges = listEdges(db, serverId, bankId, { limit: 100 }).data;
    assert.equal(edges.length, 2);
    const labels = edges.map((e) => e.cge_properties.label).sort();
    assert.deepEqual(labels, ['in-pair forward', 'in-pair reverse']);
    for (const e of edges) {
      assert.deepEqual([e.cge_source_id, e.cge_target_id].sort(), ['a-com:COM-AAA', 'a-com:COM-AAB']);
    }
  });

  it('fails with SCOPE_MISMATCH only when no emitted edge is on the scoped pair', async () => {
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['canonical', 'active'], { display_name: 'A', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['canonical', 'active'], { display_name: 'B', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAC', ['canonical', 'active'], { display_name: 'C', provenance: { source: 'hindsight' } });

    const model = makeEdgeContextModel('a-com:COM-AAA', 'a-com:COM-AAB');
    const result = await applyModelOutput(db, serverId, bankId, model, makeTableEnvelope([
      ['a-com:COM-AAA', 'a-com:COM-AAC', 'sends', 'neighbourhood row', 'y', '-', ['e3']],
    ]));
    assert.equal(result.success, false);
    assert.equal(result.code, 'SCOPE_MISMATCH');
    assert.equal(result.scopeMismatches.length, 1);

    const edges = listEdges(db, serverId, bankId, { limit: 100 }).data;
    assert.equal(edges.length, 0);
  });
});
