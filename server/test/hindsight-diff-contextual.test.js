import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import express from 'express';
import Database from 'better-sqlite3';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import { setTestDb } from '../src/db/connection.js';
import { upsertNode, upsertEdge } from '../src/db/crud/contextual-graph.js';
import { createMentalModel } from '../src/db/crud/mental-models.js';
import router from '../src/routes/hindsight.js';
import { UNIFIED_RESPONSE_SCHEMA } from '../src/services/contextual-graph/unified-response-schema.js';

const serverId = 1;
const bankId = 'bank-1';

function makeDb() {
  clearCache();
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  db.prepare('INSERT INTO servers (svr_name, svr_base_url, svr_contextual_graph_banks) VALUES (?, ?, ?)').run(
    'Test',
    'http://hindsight',
    JSON.stringify([{ bank_id: bankId, mode: 'manual' }]),
  );
  return db;
}

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/hindsight', router);
  return app;
}

// Seed a working-graph edge carrying a model_ref whose model_ext_id has NO
// backing template row (the restricted edge-template case).
function seedEdgeRefWithMissingTemplate(db, extId, modelExtId, sourceId, targetId) {
  upsertNode(db, serverId, bankId, sourceId, ['active', 'grounded'], { display_name: sourceId });
  upsertNode(db, serverId, bankId, targetId, ['active', 'grounded'], { display_name: targetId });
  upsertEdge(db, serverId, bankId, `e-${sourceId}-${targetId}`, sourceId, targetId, null, {
    provenance: {
      model_refs: [{
        ext_id: extId,
        model_ext_id: modelExtId,
        scope: { source_id: sourceId, target_id: targetId },
        attached_at: '2026-01-01T00:00:00Z',
      }],
    },
  });
}

// Seed a working-graph edge whose model_ref points at a REAL edge-scope
// template row; the diff candidate must carry the template's settings.
function seedEdgeRefWithTemplate(db, extId, modelExtId, sourceId, targetId) {
  upsertNode(db, serverId, bankId, sourceId, ['active', 'grounded'], { display_name: sourceId });
  upsertNode(db, serverId, bankId, targetId, ['active', 'grounded'], { display_name: targetId });
  upsertEdge(db, serverId, bankId, `e-${sourceId}-${targetId}`, sourceId, targetId, null, {
    labels: ['grounded'],
    provenance: {
      model_refs: [{
        ext_id: extId,
        model_ext_id: modelExtId,
        scope: { source_id: sourceId, target_id: targetId },
        attached_at: '2026-01-01T00:00:00Z',
      }],
    },
  });
}

function remoteModel(extId, overrides = {}) {
  return {
    id: extId,
    name: 'Edge context billing: X ↔ Y',
    source_query: 'composed prompt text',
    max_tokens: 8192,
    tags: [],
    trigger: {
      mode: 'delta',
      refresh_after_consolidation: true,
      exclude_mental_models: true,
      exclude_mental_model_ids: [],
      tags_match: 'any_strict',
      budget: 'mid',
      fact_types: ['observation'],
      response_schema: UNIFIED_RESPONSE_SCHEMA,
    },
    ...overrides,
  };
}

function mockHindsight(models) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/mental-models?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: models, total: models.length }),
      };
    }
    return { ok: false, status: 404, text: async () => 'not found', json: async () => ({}) };
  };
  return () => { globalThis.fetch = orig; };
}

describe('hindsight diff — contextual edge models use the template row, not join-table data', () => {
  let db;
  let restoreFetch;

  beforeEach(() => {
    db = makeDb();
    setTestDb(db);
  });
  afterEach(() => {
    setTestDb(null);
    if (restoreFetch) restoreFetch();
    restoreFetch = null;
  });

  it('row-less restricted edge ref: candidate carries no fabricated empty settings', async () => {
    const extId = 'edge-ctx-billing-svc:A|svc:B';
    const modelExtId = 'edge-ctx-billing-{source-id}|{target-id}'; // deliberately NOT in mental_models
    seedEdgeRefWithMissingTemplate(db, extId, modelExtId, 'svc:A', 'svc:B');
    restoreFetch = mockHindsight([remoteModel(extId)]);

    const res = await request(makeApp()).get(
      `/api/v1/hindsight/diff?object=mental-models&server_id=${serverId}&bank_id=${bankId}`,
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { same, different, only_hindsight } = res.body.data;
    // No template row -> no local candidate can be composed -> stays only_hindsight,
    // but crucially it must NOT appear in `different` with empty arch attributes.
    assert.equal(different.filter((r) => r.ext_id === extId).length, 0);
    assert.equal(only_hindsight.filter((r) => r.ext_id === extId).length, 1);
    assert.equal(same.filter((r) => r.ext_id === extId).length, 0);
  });

  it('ref with real template row: candidate settings come from the template, substituted with scope ids', async () => {
    const modelExtId = 'edge-ctx-{source-id}|{target-id}'; // seeded system template
    const extId = 'edge-ctx-svc:A|svc:B';
    seedEdgeRefWithTemplate(db, extId, modelExtId, 'svc:A', 'svc:B');

    // Remote model matches the seeded template's trigger config so only the
    // composed prompt could differ; we assert the arch candidate fields instead.
    restoreFetch = mockHindsight([remoteModel(extId, { name: `Edge context: svc:A ↔ svc:B` })]);

    const res = await request(makeApp()).get(
      `/api/v1/hindsight/diff?object=mental-models&server_id=${serverId}&bank_id=${bankId}`,
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const all = [...res.body.data.same, ...res.body.data.different];
    const row = all.find((r) => r.ext_id === extId);
    assert.ok(row, 'contextual candidate should be classified (same or different)');
    assert.equal(row.arch.is_contextual, true);
    // Template-derived attributes, not empty stub values:
    assert.equal(row.arch.max_tokens, 8192); // seeded edge-ctx template maxTokens
    assert.equal(row.arch.exclude_all_mental_models, true); // seeded template excludeAllMentalModels 'true'
    assert.equal(row.arch.refresh_mode, 'delta');
    assert.ok(String(row.arch.name).includes('svc:A'), `name should be substituted: ${row.arch.name}`);
    assert.ok(String(row.arch.source_query).includes('svc:A'), 'source_query should be substituted');
    assert.ok(row.arch.composed_query, 'composed_query present');
  });
});
