import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import { upsertNode, upsertEdge } from '../src/db/crud/contextual-graph.js';
import { createView, getView, syncViewsFromContextualGraph } from '../src/db/crud/views.js';

function getTestDb() {
  clearCache();
  const file = path.join(process.cwd(), `tmp/test-views-sync-refid-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  db.prepare('INSERT INTO servers (svr_base_url, svr_name) VALUES (?, ?)').run('http://hindsight', 'test');
  const serverId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
  return { db, file, serverId };
}

describe('syncViewsFromContextualGraph edge identity (ref_id)', () => {
  let db;
  let file;
  let serverId;

  beforeEach(() => {
    ({ db, file, serverId } = getTestDb());
  });

  afterEach(() => {
    db.close();
    try { fs.unlinkSync(file); } catch {}
  });

  it('keeps view edges whose view-local id differs from ref_id (MCP save_view shape)', () => {
    const bankId = 'bank';
    const src = 'a-com:COM-001';
    const dst = 'a-com:COM-002';
    const cgeId = 'edge-ctx-a-com:COM-001-a-com:COM-002-sends-87f03e23';

    assert.equal(upsertNode(db, serverId, bankId, src, ['a-com'], { name: 'Src' }).success, true);
    assert.equal(upsertNode(db, serverId, bankId, dst, ['a-com'], { name: 'Dst' }).success, true);
    assert.equal(upsertEdge(db, serverId, bankId, cgeId, src, dst, 'sends', { label: 'Device fund data' }).success, true);

    // MCP save_view writes id = "edge-<cge_id>" (prefixed) but ref_id = bare cge_id.
    const viewId = createView(db, {
      server_id: serverId,
      bank_id: bankId,
      name: 'MCP-shaped view',
      graph: {
        nodes: [
          { id: `entity-${src}`, type: 'entity', ref_id: src, label: 'Src', name: 'Src', entity_type: 'a-com', properties: {}, style: {} },
          { id: `entity-${dst}`, type: 'entity', ref_id: dst, label: 'Dst', name: 'Dst', entity_type: 'a-com', properties: {}, style: {} },
        ],
        edges: [
          {
            id: `edge-${cgeId}`,
            type: 'default',
            source: `entity-${src}`,
            target: `entity-${dst}`,
            ref_id: cgeId,
            source_ref_id: src,
            target_ref_id: dst,
            label: 'Device fund data',
            edge_type: 'sends',
            properties: { directed: true, label: 'Device fund data', detail: '' },
          },
        ],
      },
      layout: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
    }).data;

    const first = syncViewsFromContextualGraph(db, serverId, bankId);
    assert.equal(first.success, true, first.error);

    const after = getView(db, viewId).data;
    const edges = after.view_graph.edges;
    assert.equal(edges.length, 1, `sync must not remove the MCP-shaped edge, got ${edges.length}`);
    assert.equal(edges[0].ref_id, cgeId);
    assert.equal(edges[0].source, `entity-${src}`);
    assert.equal(edges[0].target, `entity-${dst}`);

    // Second sync must be stable (no churn).
    const second = syncViewsFromContextualGraph(db, serverId, bankId);
    assert.equal(second.data.changed, 0, 'second sync should report no changes');
  });
});
