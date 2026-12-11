import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import path from 'node:path';
import { addContext } from '../src/services/contextual-graph/add-context.js';
import { ensureSchema } from '../src/db/ensure-schema.js';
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

function seedEntities(db, rows) {
  for (const { type, entityId, name } of rows) {
    const typeRow = db.prepare('SELECT et_id FROM entity_types WHERE et_type_name = ?').get(type);
    const etId = typeRow ? typeRow.et_id : db.prepare('INSERT INTO entity_types (et_type_name, et_case_match, et_id_format_prefix) VALUES (?, ?, ?)').run(type, 'insensitive', type).lastInsertRowid;
    db.prepare('INSERT OR IGNORE INTO entities (ent_type_id, ent_entity_id, ent_name) VALUES (?, ?, ?)').run(etId, entityId, name);
  }
}

function makeFetchGraph({ nodes = [], edges = [] }) {
  return async () => ({ success: true, data: { nodes, edges } });
}

function collectDeployBatch() {
  const composed = [];
  const deployBatch = async (_db, _serverId, _bankId, specs) => {
    for (const spec of specs) composed.push(spec.ext_id);
    return { success: true, composed: specs.map((s) => s.ext_id), pushed: specs.map((s) => s.ext_id), unchanged: [], failed: [] };
  };
  return { composed, deployBatch };
}

describe('addContext subset options', () => {
  let db;
  let serverId;

  beforeEach(() => {
    db = makeDb();
    serverId = seedServer(db);
  });

  it('only contextualizes the specified node subset', async () => {
    seedEntities(db, [
      { type: 'svc', entityId: 'SVC-AAG', name: 'Billing Service' },
      { type: 'svc', entityId: 'SVC-AAH', name: 'Invoice Service' },
      { type: 'svc', entityId: 'SVC-AAL', name: 'Payment Service' },
    ]);

    const fetchGraph = makeFetchGraph({
      nodes: [
        { data: { id: 'h1', label: 'svc:SVC-AAG' } },
        { data: { id: 'h2', label: 'svc:SVC-AAH' } },
        { data: { id: 'h3', label: 'svc:SVC-AAL' } },
      ],
      edges: [
        { data: { source: 'h1', target: 'h2', weight: 3 } },
        { data: { source: 'h2', target: 'h3', weight: 3 } },
      ] });

    const { composed, deployBatch } = collectDeployBatch();

    const result = await addContext(db, serverId, 'Demo-API', {
      fetchGraph,
      deployBatch,
      node_ids: ['svc:SVC-AAG', 'svc:SVC-AAH'],
            allowed_models: ['entity-summary-{entity-id}', 'entity-capabilities-{entity-id}', 'edge-ctx-{source-id}|{target-id}'],
      import_skeleton: true });

    assert.equal(result.success, true);
    assert.equal(result.queued.node, 4, 'only 2 nodes × 2 node-scoped models');
    assert.equal(result.queued.edge, 1, 'only 1 edge-ctx spec for the pair inside subset');
    assert.equal(result.queued.discover, 0, 'discovery disabled');
    assert.ok(composed.includes('entity-summary-svc:SVC-AAG'));
    assert.ok(composed.includes('entity-capabilities-svc:SVC-AAG'));
    assert.ok(composed.includes('entity-summary-svc:SVC-AAH'));
    assert.ok(composed.includes('entity-capabilities-svc:SVC-AAH'));
    assert.ok(!composed.includes('entity-summary-svc:SVC-AAL'));
  });

  it('skips skeleton import and contextualizes the current working graph', async () => {
    seedEntities(db, [
      { type: 'svc', entityId: 'SVC-AAG', name: 'Billing Service' },
      { type: 'svc', entityId: 'SVC-AAH', name: 'Invoice Service' },
    ]);

    const { upsertNode } = await import('../src/db/crud/contextual-graph.js');
    upsertNode(db, serverId, 'Demo-API', 'svc:SVC-AAG', ['canonical', 'active'], {
      display_name: 'Billing Service',
      provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, 'Demo-API', 'svc:SVC-AAH', ['canonical', 'active'], {
      display_name: 'Invoice Service',
      provenance: { source: 'hindsight' } });

    const fetchGraph = makeFetchGraph({ nodes: [], edges: [] });
    const { composed, deployBatch } = collectDeployBatch();

    const result = await addContext(db, serverId, 'Demo-API', {
      fetchGraph,
      deployBatch,
      import_skeleton: false,
      allowed_models: ['entity-summary-{entity-id}', 'entity-capabilities-{entity-id}'],
    });

    assert.equal(result.success, true);
    assert.equal(result.queued.node, 4);
    assert.ok(composed.includes('entity-summary-svc:SVC-AAG'));
    assert.ok(composed.includes('entity-summary-svc:SVC-AAH'));
  });

  it('node-scope template with attachments provisions only for the attached entity', async () => {
    seedEntities(db, [
      { type: 'svc', entityId: 'SVC-AAG', name: 'Billing Service' },
      { type: 'svc', entityId: 'SVC-AAH', name: 'Invoice Service' },
      { type: 'svc', entityId: 'SVC-AAL', name: 'Payment Service' },
    ]);

    const { upsertNode } = await import('../src/db/crud/contextual-graph.js');
    const { createMentalModel, addMentalModelEntity } = await import('../src/db/crud/mental-models.js');
    for (const id of ['svc:SVC-AAG', 'svc:SVC-AAH', 'svc:SVC-AAL']) {
      upsertNode(db, serverId, 'Demo-API', id, ['canonical', 'active'], {
        display_name: id,
        provenance: { source: 'hindsight' } });
    }

    const tpl = createMentalModel(db, {
      mm_ext_id: 'my-node-{entity-id}',
      mm_name: 'My Node {entity-id}',
      mm_source_query: 'q {entity-id}',
      mm_is_template: 'true',
      mm_derivation_scope: 'node',
    });
    const mmId = Number(tpl.data);
    const entAag = db.prepare("SELECT ent_id FROM entities WHERE ent_entity_id = 'SVC-AAG'").get().ent_id;
    const attached = addMentalModelEntity(db, mmId, entAag);
    assert.equal(attached.success, true, attached.error);

    const { composed, deployBatch } = collectDeployBatch();
    const result = await addContext(db, serverId, 'Demo-API', {
      fetchGraph: makeFetchGraph({ nodes: [], edges: [] }),
      deployBatch,
      import_skeleton: false,
      allowed_models: ['my-node-{entity-id}'],
    });

    assert.equal(result.success, true);
    assert.equal(result.queued.node, 1, 'only the attached entity gets a model');
    assert.ok(composed.includes('my-node-svc:SVC-AAG'));
    assert.ok(!composed.includes('my-node-svc:SVC-AAH'));
    assert.ok(!composed.includes('my-node-svc:SVC-AAL'));
  });
});
