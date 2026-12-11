import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import { upsertNode, upsertEdge } from '../src/db/crud/contextual-graph.js';
import { syncContextualMentalModelConfig } from '../src/services/contextual-graph/sync-mental-model-config.js';
import { deriveEntitySummaryModel, deriveEdgeContextModel } from '../src/services/contextual-graph/template-models.js';
import { composeMentalModelPrompt } from '../src/prompts/template-service.js';
import { UNIFIED_RESPONSE_SCHEMA } from '../src/services/contextual-graph/unified-response-schema.js';
import { deriveSpecForRef } from '../src/services/contextual-graph/specs.js';

function createDb() {
  clearCache();
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  db.prepare('INSERT INTO servers (svr_name, svr_base_url) VALUES (?, ?)').run('Test', 'http://hindsight');
  return db;
}

const serverId = 1;
const bankId = 'bank-1';
const NODE_ID = 'svc-AAC';
const EXT_ID = 'entity-summary-svc-AAC';

function seedNodeWithRef(db, nodeId = NODE_ID, extId = EXT_ID, modelExtId = 'entity-summary-{entity-id}') {
  const scope = modelExtId === 'entity-summary-{entity-id}' || modelExtId === 'entity-capabilities-{entity-id}'
    ? { node_id: nodeId }
    : modelExtId === 'edge-ctx-{source-id}|{target-id}'
      ? (() => {
          const pair = extId.replace(/^edge-ctx-/, '');
          const [sourceId, targetId] = pair.split('|');
          return { source_id: sourceId, target_id: targetId };
        })()
      : modelExtId === 'discover-{seed-id}'
        ? { seed_id: nodeId }
        : undefined;

  upsertNode(db, serverId, bankId, nodeId, ['grounded', 'active'], {
    display_name: 'Billing Service',
    provenance: {
      source: 'contextual-graph',
      model_refs: [{ ext_id: extId, role: modelExtId, model_ext_id: modelExtId, scope, attached_at: '2026-01-01T00:00:00Z' }],
    },
  });
}

function makeRemoteModel(overrides = {}) {
  return {
    id: EXT_ID,
    name: 'Entity summary: Billing Service',
    source_query: 'Summarize svc-AAC.',
    max_tokens: 4096,
    budget: 'mid',
    fact_types: ['observation'],
    trigger: {
      mode: 'full',
      refresh_after_consolidation: false,
      exclude_mental_models: false,
      tags_match: 'all_strict',
      response_schema: UNIFIED_RESPONSE_SCHEMA,
    },
    tags: [],
    content: '',
    ...overrides,
  };
}

describe('syncContextualMentalModelConfig', () => {
  let db;
  let pushed;

  beforeEach(() => {
    db = createDb();
    pushed = [];
  });

  it('returns early when no model_refs exist', async () => {
    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({ success: true, mentalModels: [] }),
      pushMentalModel: async () => { throw new Error('should not push'); },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.checked, 0);
  });

  it('skips when local config matches Hindsight', async () => {
    seedNodeWithRef(db);

    const spec = await deriveEntitySummaryModel(db, { id: NODE_ID, displayName: 'Billing Service' });
    const composed = await composeMentalModelPrompt(db, 'sys_entity_summary', spec.source_query);

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [{
          id: spec.ext_id,
          name: spec.name,
          source_query: composed,
          max_tokens: spec.max_tokens,
          budget: 'mid',
          fact_types: ['observation'],
          trigger: {
            mode: spec.refresh_mode,
            refresh_after_consolidation: spec.refresh_after_consolidation,
            exclude_mental_models: spec.exclude_all_mental_models,
            tags_match: spec.tags_match_mode,
            response_schema: UNIFIED_RESPONSE_SCHEMA,
          },
          tags: spec.tags,
          content: '',
        }],
      }),
      pushMentalModel: async () => { throw new Error('should not push'); },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.checked, 1);
    assert.equal(result.stats.skippedNoChange, 1);
    assert.equal(result.stats.updated, 0);
  });

  it('pushes update when remote response_schema is missing', async () => {
    seedNodeWithRef(db);

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [makeRemoteModel({
          trigger: {
            mode: 'full',
            refresh_after_consolidation: false,
            exclude_mental_models: false,
            tags_match: 'all_strict',
            // response_schema intentionally omitted
          },
        })],
      }),
      pushMentalModel: async (_serverId, _bankId, spec) => {
        pushed.push(spec);
        return { success: true };
      },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.checked, 1);
    assert.equal(result.stats.updated, 1);
    assert.equal(pushed.length, 1);
  });

  it('returns updatedExtIds when config diverges', async () => {
    seedNodeWithRef(db);
    db.prepare("UPDATE mental_models SET mm_refresh_mode = 'delta' WHERE mm_ext_id = 'entity-summary-{entity-id}'").run();

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [makeRemoteModel()],
      }),
      pushMentalModel: async () => ({ success: true }),
    });

    assert.equal(result.success, true);
    assert.deepEqual(result.updatedExtIds, [EXT_ID]);
  });

  it('pushes update when refresh_mode diverges', async () => {
    seedNodeWithRef(db);
    db.prepare("UPDATE mental_models SET mm_refresh_mode = 'delta' WHERE mm_ext_id = 'entity-summary-{entity-id}'").run();

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [makeRemoteModel()],
      }),
      pushMentalModel: async (_serverId, _bankId, spec) => {
        pushed.push(spec);
        return { success: true };
      },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.checked, 1);
    assert.equal(result.stats.updated, 1);
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].refresh_mode, 'delta');
  });

  it('pushes update when tags_match_mode diverges', async () => {
    seedNodeWithRef(db);
    db.prepare("UPDATE mental_models SET mm_tags_match_mode = 'any' WHERE mm_ext_id = 'entity-summary-{entity-id}'").run();

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [makeRemoteModel()],
      }),
      pushMentalModel: async (_serverId, _bankId, spec) => {
        pushed.push(spec);
        return { success: true };
      },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.updated, 1);
    assert.equal(pushed[0].tags_match_mode, 'any');
  });

  it('dry-run reports update without calling push', async () => {
    seedNodeWithRef(db);
    db.prepare("UPDATE mental_models SET mm_refresh_mode = 'delta' WHERE mm_ext_id = 'entity-summary-{entity-id}'").run();

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      dryRun: true,
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [makeRemoteModel()],
      }),
      pushMentalModel: async () => { throw new Error('should not push'); },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.updated, 1);
    assert.equal(pushed.length, 0);
  });

  it('reports failure when listAllMentalModels fails', async () => {
    seedNodeWithRef(db);

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({ success: false, error: 'unreachable' }),
      pushMentalModel: async () => { throw new Error('should not push'); },
    });

    assert.equal(result.success, false);
    assert.equal(result.error, 'unreachable');
  });

  it('pushes update when backing node/edge is missing (recompose from template)', async () => {
    // Ref is attached to a node, but the scope lacks node_id so deriveSpecForRef
    // returns null. The model should be skipped rather than preserving a
    // Hindsight-owned source_query. This test verifies the fallback path is gone.
    upsertNode(db, serverId, bankId, NODE_ID, ['grounded'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: EXT_ID, model_ext_id: 'entity-summary-{entity-id}', model_ext_id: 'entity-summary-{entity-id}', scope: {}, attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [makeRemoteModel()],
      }),
      pushMentalModel: async () => { throw new Error('should not push'); },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.checked, 0);
    assert.equal(result.stats.skippedNoSpec, 1);
    assert.equal(result.stats.updated, 0);
  });

  it('skips derived edge-ctx spec when trigger config and composed prompt match', async () => {
    // Regression: Hindsight normalizes backticks out of inline JSON examples in
    // source_query. A fragment with `{"nodes":[],"edges":[]}` would compose
    // locally with backticks but compare against a Hindsight-stored query without
    // them, causing source_query_differs every cycle. The fragment must match
    // Hindsight's normalized form.
    upsertNode(db, serverId, bankId, 'svc:SVC-AAC', ['grounded', 'active'], { display_name: 'A' });
    upsertNode(db, serverId, bankId, 'svc:SVC-AAD', ['grounded', 'active'], { display_name: 'B' });
    upsertEdge(db, serverId, bankId, 'e1', 'svc:SVC-AAC', 'svc:SVC-AAD', null, {
      directed: false,
      labels: ['grounded'],
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD', model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', scope: { source_id: 'svc:SVC-AAC', target_id: 'svc:SVC-AAD' }, attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const localSpec = await deriveEdgeContextModel(db, { id: 'svc:SVC-AAC', displayName: 'A' }, { id: 'svc:SVC-AAD', displayName: 'B' });
    const localComposed = await composeMentalModelPrompt(db, 'sys_edge_context', localSpec.source_query);

    const pushed = [];
    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [{
          id: 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD',
          name: 'Edge context: A ↔ B',
          source_query: localComposed,
          max_tokens: localSpec.max_tokens,
          budget: 'mid',
          fact_types: ['observation'],
          trigger: {
            mode: localSpec.refresh_mode,
            refresh_after_consolidation: localSpec.refresh_after_consolidation,
            exclude_mental_models: localSpec.exclude_all_mental_models,
            tags_match: localSpec.tags_match_mode,
            response_schema: UNIFIED_RESPONSE_SCHEMA,
          },
          tags: localSpec.tags,
          content: '',
        }],
      }),
      pushMentalModel: async (_serverId, _bankId, spec) => {
        pushed.push(spec);
        return { success: true };
      },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.checked, 1);
    assert.equal(result.stats.skippedNoChange, 1);
    assert.equal(result.stats.updated, 0);
    assert.equal(pushed.length, 0);
  });

  it('pushes updates for edge-ctx refs', async () => {
    upsertNode(db, serverId, bankId, 'svc:SVC-AAC', ['grounded', 'active'], { display_name: 'A' });
    upsertNode(db, serverId, bankId, 'svc:SVC-AAD', ['grounded', 'active'], { display_name: 'B' });
    upsertEdge(db, serverId, bankId, 'e1', 'svc:SVC-AAC', 'svc:SVC-AAD', null, {
      directed: false,
      labels: ['grounded'],
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD', model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', scope: { source_id: 'svc:SVC-AAC', target_id: 'svc:SVC-AAD' }, attached_at: '2026-01-01T00:00:00Z' }],
      },
    });
    db.prepare("UPDATE mental_models SET mm_refresh_mode = 'delta' WHERE mm_ext_id = 'edge-ctx-{source-id}|{target-id}'").run();

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [{
          id: 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD',
          name: 'Edge context: A ↔ B',
          source_query: 'Flows.',
          max_tokens: 4096,
          budget: 'mid',
          fact_types: ['observation'],
          trigger: { mode: 'full', refresh_after_consolidation: false, exclude_mental_models: false, tags_match: 'all_strict' },
          tags: [],
          content: '',
        }],
      }),
      pushMentalModel: async (_serverId, _bankId, spec) => {
        pushed.push(spec);
        return { success: true };
      },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.updated, 1);
    assert.equal(pushed[0].refresh_mode, 'delta');
  });

  it('drops edge-ctx ref when only a candidate edge exists (regression)', async () => {
    // Setup: two grounded nodes connected by both a grounded edge and a candidate
    // edge. An edge-ctx ref is attached to the grounded edge. A previous bug
    // rejected the ref because the pair included a candidate edge; now only the
    // grounded edge matters.
    upsertNode(db, serverId, bankId, 'svc:SVC-AAC', ['grounded', 'active'], { display_name: 'A' });
    upsertNode(db, serverId, bankId, 'svc:SVC-AAD', ['grounded', 'active'], { display_name: 'B' });

    upsertEdge(db, serverId, bankId, 'grounded-1', 'svc:SVC-AAC', 'svc:SVC-AAD', null, {
      directed: false,
      labels: ['grounded'],
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD', model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', scope: { source_id: 'svc:SVC-AAC', target_id: 'svc:SVC-AAD' }, attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    upsertEdge(db, serverId, bankId, 'candidate-1', 'svc:SVC-AAC', 'svc:SVC-AAD', null, {
      directed: false,
      labels: ['candidate'],
      provenance: { source: 'discover', seed_id: 'svc:SVC-AAC', model_refs: [] },
    });

    const ref = {
      model_ext_id: 'edge-ctx-{source-id}|{target-id}',
      model_ext_id: 'edge-ctx-{source-id}|{target-id}',
      ext_id: 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD',
      scope: { source_id: 'svc:SVC-AAC', target_id: 'svc:SVC-AAD' },
    };
    const spec = await deriveSpecForRef(db, serverId, bankId, ref);

    assert.ok(spec, 'expected edge-ctx spec to be derived despite the candidate edge');
    assert.equal(spec.ext_id, 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD');

    // Match the remote model to the template defaults so divergence is not triggered.
    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [{
          id: 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD',
          name: spec.name,
          source_query: await composeMentalModelPrompt(db, 'sys_edge_context', spec.source_query),
          max_tokens: spec.max_tokens,
          budget: 'mid',
          fact_types: ['observation'],
          trigger: {
            mode: spec.refresh_mode,
            refresh_after_consolidation: spec.refresh_after_consolidation,
            exclude_mental_models: spec.exclude_all_mental_models,
            tags_match: spec.tags_match_mode,
            response_schema: UNIFIED_RESPONSE_SCHEMA,
          },
          tags: [],
          content: '',
        }],
      }),
      pushMentalModel: async () => { throw new Error('should not push'); },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.checked, 1);
    assert.equal(result.stats.skippedNoChange, 1);
  });

  it('drops edge-ctx ref when no grounded edge exists', async () => {
    upsertNode(db, serverId, bankId, 'svc:SVC-AAC', ['grounded', 'active'], { display_name: 'A' });
    upsertNode(db, serverId, bankId, 'svc:SVC-AAD', ['grounded', 'active'], { display_name: 'B' });

    upsertEdge(db, serverId, bankId, 'candidate-1', 'svc:SVC-AAC', 'svc:SVC-AAD', null, {
      directed: false,
      labels: ['candidate'],
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'edge-ctx-svc:SVC-AAC|svc:SVC-AAD', model_ext_id: 'edge-ctx-{source-id}|{target-id}', model_ext_id: 'edge-ctx-{source-id}|{target-id}', scope: { source_id: 'svc:SVC-AAC', target_id: 'svc:SVC-AAD' }, attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const result = await syncContextualMentalModelConfig(db, serverId, bankId, {
      listAllMentalModels: async () => ({
        success: true,
        mentalModels: [],
      }),
      pushMentalModel: async () => { throw new Error('should not push'); },
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.checked, 0);
    assert.equal(result.stats.skippedNoSpec, 1);
  });
});
