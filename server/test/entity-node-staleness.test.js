import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import { upsertNode, upsertEdge, getNode, listEdges } from '../src/db/crud/contextual-graph.js';
import { createEntity, deleteEntity } from '../src/db/crud/entities.js';
import { markGraphNodesStaleForEntity } from '../src/services/contextual-graph/entity-node-staleness.js';

function createTestDb() {
  const file = path.join(process.cwd(), `tmp/test-entity-stale-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  db.prepare('INSERT INTO servers (svr_base_url, svr_name, svr_contextual_graph_banks) VALUES (?, ?, ?)')
    .run('http://hindsight', 'test', JSON.stringify([{ bank_id: 'demo-bank', mode: 'manual' }]));
  const serverId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
  return { db, file, serverId };
}

describe('entity delete marks graph node stale', () => {
  let db, file, serverId;

  beforeEach(() => {
    ({ db, file, serverId } = createTestDb());
    clearCache();
  });

  afterEach(() => {
    db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(file + suffix); } catch { /* ignore */ }
    }
  });

  it('marks node + incident edges stale across managed banks, palette filter excludes them', () => {
    // Working-graph node for the canonical entity a-sys:OLD (canonical resolution: type:id)
    upsertNode(db, serverId, 'demo-bank', 'a-sys:OLD', ['canonical', 'active'], { name: 'OLD' });
    upsertNode(db, serverId, 'demo-bank', 'a-con:NEW', ['canonical', 'active'], { name: 'NEW' });
    upsertEdge(db, serverId, 'demo-bank', 'edge-1', 'a-sys:OLD', 'a-con:NEW', 'rel', { labels: ['grounded', 'active'] });
    upsertEdge(db, serverId, 'demo-bank', 'edge-2', 'a-con:NEW', 'a-con:NEW', null, { labels: ['grounded'] });

    // Catalog entity matching the node id a-sys:OLD (a-sys is a seeded standard type)
    const typeId = db.prepare("SELECT et_id FROM entity_types WHERE et_type_name = 'a-sys'").get().et_id;
    const entId = createEntity(db, { type_id: typeId, entity_id: 'OLD', name: 'OLD', description: null, aliases: [], case_match: null, word_boundary_match: null, generated_by: 'user' }).data;

    const result = deleteEntity(db, entId);
    assert.equal(result.success, true);

    const node = getNode(db, serverId, 'demo-bank', 'a-sys:OLD');
    assert.ok(node.data.labels.includes('stale'), 'node should be marked stale');
    assert.ok(node.data.labels.includes('canonical'), 'original labels preserved');

    const other = getNode(db, serverId, 'demo-bank', 'a-con:NEW');
    assert.ok(!other.data.labels.includes('stale'), 'other node untouched');

    const edges = listEdges(db, serverId, 'demo-bank', { limit: 100 }).data;
    const e1 = edges.find((e) => e.cge_id === 'edge-1');
    const e2 = edges.find((e) => e.cge_id === 'edge-2');
    assert.ok(e1.cge_properties.labels.includes('stale'), 'incident edge stale');
    assert.ok(!e2.cge_properties.labels.includes('stale'), 'non-incident edge untouched');

    // Simulate the palette filter: grounded + !candidate + !stale
    const nodes = [node.data, other.data].map((n) => ({ labels: n.labels }));
    const paletteVisible = nodes.filter((n) =>
      (n.labels.includes('canonical') || n.labels.includes('grounded')) &&
      !n.labels.includes('candidate') &&
      !n.labels.includes('stale'));
    assert.equal(paletteVisible.length, 1);
    assert.equal(paletteVisible[0].labels.includes('stale'), false);
  });

  it('markGraphNodesStaleForEntity is a no-op for unknown entity id', () => {
    upsertNode(db, serverId, 'demo-bank', 'a-sys:X', ['canonical'], {});
    const r = markGraphNodesStaleForEntity(db, { ent_entity_id: 'NOPE', et_type_name: 'a-sys' });
    assert.deepEqual(r, { nodes: 0, edges: 0 });
    const node = getNode(db, serverId, 'demo-bank', 'a-sys:X');
    assert.ok(!node.data.labels.includes('stale'));
  });
});
