import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import {
  addMentalModelEntity,
  addMentalModelEdgeEntityPair,
  removeMentalModelEdgeEntityPair,
  listMentalModelEdgeEntityPairs,
  listMentalModelEdgeEntityPairIds,
  createMentalModel,
  deriveMentalModels,
  isContextualScopeTemplate,
} from '../src/db/crud/mental-models.js';

let db;
let file;

function getTestDb() {
  clearCache();
  file = path.join(process.cwd(), `tmp/test-edge-pairs-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
}

function makeEntity(db, entityId, name) {
  const typeId = db.prepare("INSERT INTO entity_types (et_type_name, et_id_format_prefix) VALUES (?, ?)").run(`t-${entityId}`, entityId).lastInsertRowid;
  return db.prepare(
    "INSERT INTO entities (ent_type_id, ent_entity_id, ent_name, ent_generated_by) VALUES (?, ?, ?, 'user')"
  ).run(typeId, entityId, name).lastInsertRowid;
}

function makeTemplate(db, scope) {
  const result = createMentalModel(db, {
    mm_ext_id: `test-${scope}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    mm_name: `test ${scope}`,
    mm_source_query: 'query',
    mm_is_template: 'true',
    mm_derivation_scope: scope,
  });
  assert.equal(result.success, true, result.error);
  return Number(result.data);
}

beforeEach(() => { getTestDb(); });
afterEach(() => { try { db.close(); } catch {} try { fs.rmSync(file, { force: true }); } catch {} });

describe('edge-entity pair CRUD (mental_model_edge_entities)', () => {
  it('attaches and lists an exact (from, to) pair on an edge-scope template', () => {
    const fromId = makeEntity(db, 'a-com:A', 'A');
    const toId = makeEntity(db, 'a-com:B', 'B');
    const mmId = makeTemplate(db, 'edge');

    const added = addMentalModelEdgeEntityPair(db, mmId, fromId, toId);
    assert.equal(added.success, true, added.error);
    assert.deepEqual(added.data, { mm_id: mmId, from_ent_id: fromId, to_ent_id: toId });

    const pairs = listMentalModelEdgeEntityPairs(db, mmId).data;
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].from_ent_id, fromId);
    assert.equal(pairs[0].to_ent_id, toId);
    assert.equal(pairs[0].from_entity_id, 'a-com:A');
    assert.equal(pairs[0].to_entity_id, 'a-com:B');
  });

  it('rejects pair attachment on a node-scope template', () => {
    const fromId = makeEntity(db, 'a-com:A', 'A');
    const toId = makeEntity(db, 'a-com:B', 'B');
    const mmId = makeTemplate(db, 'node');
    const res = addMentalModelEdgeEntityPair(db, mmId, fromId, toId);
    assert.equal(res.success, false);
    assert.match(res.error, /edge-scope/);
  });

  it('rejects pairs referencing unknown entities', () => {
    const fromId = makeEntity(db, 'a-com:A', 'A');
    const mmId = makeTemplate(db, 'edge');
    const res = addMentalModelEdgeEntityPair(db, mmId, fromId, 999999);
    assert.equal(res.success, false);
    assert.match(res.error, /Unknown entity/);
  });

  it('removes a pair and reports pair ids', () => {
    const fromId = makeEntity(db, 'a-com:A', 'A');
    const toId = makeEntity(db, 'a-com:B', 'B');
    const mmId = makeTemplate(db, 'edge');
    addMentalModelEdgeEntityPair(db, mmId, fromId, toId);

    assert.equal(removeMentalModelEdgeEntityPair(db, mmId, fromId, toId).data, true);
    assert.equal(removeMentalModelEdgeEntityPair(db, mmId, fromId, toId).data, false);
    assert.deepEqual(listMentalModelEdgeEntityPairIds(db, mmId).data, []);
  });

  it('node-scope templates accept node-entity attachment (guard relaxed)', () => {
    const entId = makeEntity(db, 'a-com:A', 'A');
    const mmId = makeTemplate(db, 'node');
    const res = addMentalModelEntity(db, mmId, entId);
    assert.equal(res.success, true, res.error);
    assert.equal(res.data.mm_id, mmId);
    assert.equal(res.data.ent_id, entId);
  });

  it('edge-scope templates still refuse node-entity attachment', () => {
    const entId = makeEntity(db, 'a-com:A', 'A');
    const mmId = makeTemplate(db, 'edge');
    const res = addMentalModelEntity(db, mmId, entId);
    assert.equal(res.success, false);
    assert.match(res.error, /edge-entity pair/i);
  });
});

describe('derivation with attachments', () => {
  function getTemplate(db, mmId) {
    const row = db.prepare('SELECT * FROM mental_models WHERE mm_id = ?').get(mmId);
    return { ...row, id: row.mm_id, is_template: row.mm_is_template === 'true' };
  }

  it('edge-scope template derives one instance per attached pair with placeholders substituted', () => {
    const fromId = makeEntity(db, 'a-com:A', 'Alpha');
    const toId = makeEntity(db, 'a-com:B', 'Beta');
    const mmId = makeTemplate(db, 'edge');
    addMentalModelEdgeEntityPair(db, mmId, fromId, toId);

    const tpl = {
      ...getTemplate(db, mmId),
      is_template: true,
      ext_id: 'my-edge-{source-id}|{target-id}',
      name: 'Edge {source-name} to {target-name}',
      source_query: 'rel {source-id} -> {target-id}',
      derivation_scope: 'edge',
      entities: [],
      tags: [],
    };
    const rows = deriveMentalModels(tpl, { db });
    assert.equal(rows.length, 1);
    // {source-id}/{target-id} derive as working-graph node ids (`type:bare-id`)
    // so the diff compares the same ext_id the contextual-graph sync provisions.
    assert.equal(rows[0].ext_id, 'my-edge-t-a-com:A:a-com:A|t-a-com:B:a-com:B');
    assert.equal(rows[0].name, 'Edge Alpha to Beta');
    assert.equal(rows[0].source_query, 'rel t-a-com:A:a-com:A -> t-a-com:B:a-com:B');
    assert.equal(rows[0].is_derived, true);
    assert.equal(rows[0].derived_edge.from.entity_id, 'a-com:A');
    assert.equal(rows[0].derived_edge.to.entity_id, 'a-com:B');
  });

  it('edge derivation falls back to bare entity_id when the type is unknown', () => {
    // Simulate a pair row without joined type names (as older callers may see).
    const fromId = makeEntity(db, 'a-com:A', 'Alpha');
    const toId = makeEntity(db, 'a-com:B', 'Beta');
    const mmId = makeTemplate(db, 'edge');
    addMentalModelEdgeEntityPair(db, mmId, fromId, toId);

    const tpl = {
      ...getTemplate(db, mmId),
      is_template: true,
      ext_id: 'my-edge-{source-id}|{target-id}',
      derivation_scope: 'edge',
      entities: [],
      tags: [],
    };
    // Strip type names to exercise the fallback path.
    const rows = deriveMentalModels(tpl, {
      db: {
        prepare: () => ({
          all: () => [{ from_ent_id: fromId, to_ent_id: toId, from_entity_id: 'a-com:A', to_entity_id: 'a-com:B', from_name: 'Alpha', to_name: 'Beta' }],
        }),
      },
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ext_id, 'my-edge-a-com:A|a-com:B');
  });

  it('edge-scope template with no pairs derives nothing locally', () => {
    const mmId = makeTemplate(db, 'edge');
    const tpl = { ...getTemplate(db, mmId), is_template: true, derivation_scope: 'edge', entities: [], tags: [] };
    assert.deepEqual(deriveMentalModels(tpl, { db }), []);
  });

  it('node-scope template with attached entities derives per entity', () => {
    const entId = makeEntity(db, 'a-com:A', 'Alpha');
    const mmId = makeTemplate(db, 'node');
    addMentalModelEntity(db, mmId, entId);
    const tpl = {
      ...getTemplate(db, mmId),
      is_template: true,
      ext_id: 'sum-{entity-id}',
      name: 'Sum {entity-name}',
      source_query: 'q {entity-id}',
      derivation_scope: 'node',
      entities: [{ id: entId, entity_id: 'a-com:A', name: 'Alpha' }],
      tags: [],
    };
    const rows = deriveMentalModels(tpl, { db });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ext_id, 'sum-a-com:A');
  });

  it('node-scope template with no attachments derives nothing locally (graph-wide expansion is contextual-graph)', () => {
    const mmId = makeTemplate(db, 'node');
    const tpl = { ...getTemplate(db, mmId), is_template: true, derivation_scope: 'node', entities: [], tags: [] };
    assert.deepEqual(deriveMentalModels(tpl, { db }), []);
  });
});

describe('contextual-scope classification (hindsight sync labelling)', () => {
  function getTemplate(db, mmId) {
    const row = db.prepare('SELECT * FROM mental_models WHERE mm_id = ?').get(mmId);
    return { ...row, id: row.mm_id, is_template: row.mm_is_template === 'true' };
  }

  it('node/edge scope is contextual regardless of attachment count; none is not', () => {
    assert.equal(isContextualScopeTemplate({ derivation_scope: 'node' }), true);
    assert.equal(isContextualScopeTemplate({ derivation_scope: 'edge' }), true);
    assert.equal(isContextualScopeTemplate({ derivation_scope: 'none' }), false);
    assert.equal(isContextualScopeTemplate({}), false);
    assert.equal(isContextualScopeTemplate(null), false);
  });

  it('node-scope template with attachments still derives concrete rows (classification does not change derivation)', () => {
    const entId = makeEntity(db, 'a-com:A', 'Alpha');
    const mmId = makeTemplate(db, 'node');
    addMentalModelEntity(db, mmId, entId);
    const tpl = {
      ...getTemplate(db, mmId),
      is_template: true,
      ext_id: 'sum-{entity-id}',
      derivation_scope: 'node',
      entities: [{ id: entId, entity_id: 'a-com:A', name: 'Alpha' }],
      tags: [],
    };
    const rows = deriveMentalModels(tpl, { db });
    assert.equal(rows.length, 1);
    assert.equal(isContextualScopeTemplate(tpl), true);
  });
});

describe('derivation scope immutability (route-level)', () => {
  it('PUT /mentalmodels/:id rejects changing derivation_scope with 409 SCOPE_IMMUTABLE', async () => {
    const express = (await import('express')).default;
    const request = (await import('supertest')).default;
    const { default: router } = await import('../src/routes/mental-models.js');
    const { setTestDb } = await import('../src/db/connection.js');

    setTestDb(db);
    try {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/mentalmodels', router);

      const mmId = makeTemplate(db, 'none');
      const res = await request(app)
        .put(`/api/v1/mentalmodels/${mmId}`)
        .send({ derivation_scope: 'node' });
      assert.equal(res.status, 409);
      assert.equal(res.body.code, 'SCOPE_IMMUTABLE');

      // Same scope is accepted (no-op write).
      const ok = await request(app)
        .put(`/api/v1/mentalmodels/${mmId}`)
        .send({ derivation_scope: 'none' });
      assert.equal(ok.status, 200);
    } finally {
      setTestDb(null);
    }
  });
});
