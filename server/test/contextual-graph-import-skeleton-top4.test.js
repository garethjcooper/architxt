import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import { importHindsightSkeleton } from '../src/services/contextual-graph/import-hindsight-skeleton.js';
import { listNodes } from '../src/db/crud/contextual-graph.js';

function createTestDb() {
  const file = path.join(process.cwd(), `tmp/test-contextual-import-top4-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  db.prepare('INSERT INTO servers (svr_base_url, svr_name) VALUES (?, ?)').run('http://hindsight', 'test');
  const serverId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
  return { db, file, serverId };
}

function cleanupTestDb(db, file) {
  db.close();
  fs.unlinkSync(file);
}

function makeFetchGraph(graph) {
  return async (serverId, bankId, options) => ({
    success: true,
    data: graph,
    request: { serverId, bankId, options },
  });
}

describe('importHindsightSkeleton top_k_nodes ranking', () => {
  let db;
  let file;
  let serverId;

  beforeEach(() => {
    if (db) cleanupTestDb(db, file);
    ({ db, file, serverId } = createTestDb());
    clearCache();
  });

  it('imports the top 4 nodes by mentionCount, including the highest-mention node', async () => {
    const fetchGraph = makeFetchGraph({
      nodes: [
        { data: { id: 'a-com:COM-AAA', label: 'a-com:COM-AAA', mentionCount: 3864 } },
        { data: { id: 'a-com:COM-AAB', label: 'a-com:COM-AAB', mentionCount: 3406 } },
        { data: { id: 'a-com:COM-AAI', label: 'a-com:COM-AAI', mentionCount: 1 } },
        { data: { id: 'a-com:COM-AAJ', label: 'a-com:COM-AAJ', mentionCount: 1 } },
        { data: { id: 'a-com:COM-AAP', label: 'a-com:COM-AAP', mentionCount: 1 } },
        { data: { id: 'a-com:COM-AAQ', label: 'a-com:COM-AAQ', mentionCount: 1056 } },
      ],
      edges: [
        // Edge degree alone would rank COM-AAQ first; mentionCount must win.
        { data: { source: 'a-com:COM-AAA', target: 'a-com:COM-AAB', weight: 1 } },
        { data: { source: 'a-com:COM-AAA', target: 'a-com:COM-AAQ', weight: 1 } },
        { data: { source: 'a-com:COM-AAA', target: 'a-com:COM-AAP', weight: 1 } },
        { data: { source: 'a-com:COM-AAQ', target: 'a-com:COM-AAB', weight: 1 } },
        { data: { source: 'a-com:COM-AAQ', target: 'a-com:COM-AAI', weight: 1 } },
        { data: { source: 'a-com:COM-AAQ', target: 'a-com:COM-AAJ', weight: 1 } },
      ],
    });

    const result = await importHindsightSkeleton(db, serverId, 'Demo-API', {
      top_k_nodes: 4,
    }, fetchGraph);

    assert.equal(result.success, true);
    assert.equal(result.imported.nodes, 4);

    const nodes = listNodes(db, serverId, 'Demo-API', { limit: 100 }).data;
    const importedIds = new Set(nodes.map((n) => n.cgn_id));

    if(!importedIds.has('a-com:com-aaa')) console.error('DBGIDS', [...importedIds]);
    assert.ok(importedIds.has('a-com:com-aaa'), 'expected highest-mention node COM-AAA to be imported');
    assert.ok(importedIds.has('a-com:com-aab'), 'expected COM-AAB to be imported');
    assert.ok(importedIds.has('a-com:com-aaq'), 'expected COM-AAQ to be imported');
  });

  it('falls back to edge degree when mentionCount is absent', async () => {
    const fetchGraph = makeFetchGraph({
      nodes: [
        { data: { id: 'h1', label: 'a-com:COM-AAA' } },
        { data: { id: 'h2', label: 'a-com:COM-AAB' } },
        { data: { id: 'h3', label: 'a-com:COM-AAI' } },
        { data: { id: 'h4', label: 'a-com:COM-AAJ' } },
        { data: { id: 'h5', label: 'a-com:COM-AAP' } },
        { data: { id: 'h6', label: 'a-com:COM-AAQ' } },
      ],
      edges: [
        { data: { source: 'h1', target: 'h2', weight: 1 } },
        { data: { source: 'h1', target: 'h6', weight: 1 } },
        { data: { source: 'h1', target: 'h5', weight: 1 } },
        { data: { source: 'h6', target: 'h2', weight: 1 } },
        { data: { source: 'h3', target: 'h4', weight: 1 } },
      ],
    });

    const result = await importHindsightSkeleton(db, serverId, 'Demo-API', {
      top_k_nodes: 4,
    }, fetchGraph);

    assert.equal(result.success, true);
    assert.equal(result.imported.nodes, 4);

    const nodes = listNodes(db, serverId, 'Demo-API', { limit: 100 }).data;
    const importedIds = new Set(nodes.map((n) => n.cgn_id));

    assert.ok(importedIds.has('a-com:com-aaa'), 'expected highest-degree node COM-AAA to be imported when no mentionCount');
  });
});
