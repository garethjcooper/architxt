import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import {
  deleteMentalModel,
  updateMentalModel,
  addMentalModelTag,
  addMentalModelEntity,
  removeMentalModelEntity,
  removeMentalModelTag,
  syncMentalModelTags,
  batchUpdateMentalModelConfig,
  batchUpdateMentalModelTags,
  batchUpdateMentalModelEntities,
  deriveMentalModels,
  getMentalModelWithRelations,
} from '../src/db/crud/mental-models.js';

const SEEDED_TEMPLATE_EXT_IDS = [
  'entity-summary-{entity-id}',
  'entity-capabilities-{entity-id}',
  'edge-ctx-{source-id}|{target-id}',
];

function getTestDb() {
  clearCache();
  const file = path.join(process.cwd(), `tmp/test-seeded-template-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return { db, file };
}

function getSeededTemplate(db, extId) {
  const row = db.prepare("SELECT mm_id, mm_ext_id, mm_is_template, mm_derivation_scope FROM mental_models WHERE mm_ext_id = ?").get(extId);
  if (!row) throw new Error(`Missing seeded template ${extId}`);
  return row;
}

function makeTag(db) {
  const result = db.prepare("INSERT INTO tags (tag_name, tag_generated_by) VALUES (?, 'user')").run(`tag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  return result.lastInsertRowid;
}

function makeEntity(db) {
  const typeId = db.prepare("INSERT INTO entity_types (et_type_name, et_id_format_prefix) VALUES (?, ?)").run(`test-type-${Math.random().toString(36).slice(2, 6)}`, 'test-type').lastInsertRowid;
  const entId = db.prepare(
    "INSERT INTO entities (ent_type_id, ent_entity_id, ent_name, ent_generated_by) VALUES (?, ?, ?, 'user')"
  ).run(typeId, `ent-${Math.random().toString(36).slice(2, 6)}`, 'Test Entity').lastInsertRowid;
  return { typeId, entId };
}

describe('seeded template hygiene (seeded as standard rows)', () => {
  let db, file;

  beforeEach(() => {
    ({ db, file } = getTestDb());
  });

  afterEach(() => {
    db.close();
    try { fs.unlinkSync(file); } catch {}
  });

  it('seeds the three contextual-graph templates as ordinary scoped template rows', () => {
    for (const extId of SEEDED_TEMPLATE_EXT_IDS) {
      const row = getSeededTemplate(db, extId);
      assert.equal(row.mm_is_template, 'true');
    }
    assert.equal(getSeededTemplate(db, 'entity-summary-{entity-id}').mm_derivation_scope, 'node');
    assert.equal(getSeededTemplate(db, 'entity-capabilities-{entity-id}').mm_derivation_scope, 'node');
    assert.equal(getSeededTemplate(db, 'edge-ctx-{source-id}|{target-id}').mm_derivation_scope, 'edge');
  });

  it('exposes no tags and no entities on freshly seeded templates', () => {
    for (const extId of SEEDED_TEMPLATE_EXT_IDS) {
      const { mm_id } = getSeededTemplate(db, extId);
      const relations = getMentalModelWithRelations(db, mm_id);
      assert.ok(relations.success);
      assert.deepEqual(relations.data.mm_tags, []);
      assert.deepEqual(relations.data.mm_entities, []);
    }
  });

  it('allows deleting a seeded template (no immutability guard)', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const result = deleteMentalModel(db, mm_id);
    assert.equal(result.success, true, result.error);
  });

  it('allows converting a seeded template to a non-template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const result = updateMentalModel(db, mm_id, { mm_is_template: 'false' });
    assert.equal(result.success, true, result.error);
  });

  it('allows changing a seeded template external id', () => {
    const { mm_id, mm_ext_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const result = updateMentalModel(db, mm_id, { mm_ext_id: `${mm_ext_id}-renamed` });
    assert.equal(result.success, true, result.error);
  });

  it('allows changing a seeded template name', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const result = updateMentalModel(db, mm_id, { mm_name: 'Renamed summary' });
    assert.equal(result.success, true, result.error);
  });

  it('allows editing benign config fields on a seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const result = updateMentalModel(db, mm_id, { mm_max_tokens: 4096 });
    assert.equal(result.success, true, result.error);
  });

  it('allows adding a tag to a seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const tagId = makeTag(db);
    const result = addMentalModelTag(db, mm_id, tagId);
    assert.equal(result.success, true, result.error);
  });

  it('allows removing a tag from a seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const tagId = makeTag(db);
    addMentalModelTag(db, mm_id, tagId);
    const result = removeMentalModelTag(db, mm_id, tagId);
    assert.equal(result.success, true, result.error);
  });

  it('allows syncing tags on a seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    makeTag(db); // ensure tags table path is exercised
    const result = syncMentalModelTags(db, mm_id, []);
    assert.equal(result.success, true, result.error);
  });

  it('allows adding a node entity to a node-scope seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const { entId } = makeEntity(db);
    const result = addMentalModelEntity(db, mm_id, entId);
    assert.equal(result.success, true, result.error);
  });

  it('still refuses node entities on an edge-scope seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'edge-ctx-{source-id}|{target-id}');
    const { entId } = makeEntity(db);
    const result = addMentalModelEntity(db, mm_id, entId);
    assert.equal(result.success, false);
    assert.match(result.error, /edge-entity pair/i);
  });

  it('allows removing an entity from a seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const { entId } = makeEntity(db);
    addMentalModelEntity(db, mm_id, entId);
    const result = removeMentalModelEntity(db, mm_id, entId);
    assert.equal(result.success, true, result.error);
  });

  it('allows batch updating tags on a seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const tagId = makeTag(db);
    const result = batchUpdateMentalModelTags(db, [mm_id], [tagId], []);
    assert.equal(result.success, true, result.error);
  });

  it('allows batch updating entities on a seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const { entId } = makeEntity(db);
    const result = batchUpdateMentalModelEntities(db, [mm_id], [entId], []);
    assert.equal(result.success, true, result.error);
  });

  it('can batch update config on a seeded template', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const result = batchUpdateMentalModelConfig(db, [mm_id], { max_tokens: 1024 });
    assert.strictEqual(result.success, true, result.error?.message || 'batch update should succeed');
    assert.strictEqual(result.data.modelsUpdated, 1);
    const after = db.prepare('SELECT mm_max_tokens FROM mental_models WHERE mm_id = ?').get(mm_id);
    assert.strictEqual(after.mm_max_tokens, 1024);
  });

  it('batch update persists budget and fact_types with validation', () => {
    const { mm_id } = getSeededTemplate(db, 'entity-summary-{entity-id}');
    const ok = batchUpdateMentalModelConfig(db, [mm_id], { budget: 'high', fact_types: ['world', 'observation'] });
    assert.strictEqual(ok.success, true, ok.error?.message || 'batch update should succeed');
    const row = db.prepare('SELECT mm_budget, mm_fact_types FROM mental_models WHERE mm_id = ?').get(mm_id);
    assert.strictEqual(row.mm_budget, 'high');
    assert.deepStrictEqual(JSON.parse(row.mm_fact_types), ['world', 'observation']);

    const bad = batchUpdateMentalModelConfig(db, [mm_id], { budget: 'extreme' });
    assert.strictEqual(bad.success, false);
    const badTypes = batchUpdateMentalModelConfig(db, [mm_id], { fact_types: ['nonsense'] });
    assert.strictEqual(badTypes.success, false);
  });

  it('seeded templates default to budget mid and fact_types [observation]', () => {
    for (const extId of SEEDED_TEMPLATE_EXT_IDS) {
      const { mm_id } = getSeededTemplate(db, extId);
      const row = db.prepare('SELECT mm_budget, mm_fact_types FROM mental_models WHERE mm_id = ?').get(mm_id);
      assert.strictEqual(row.mm_budget, 'mid', `${extId} budget`);
      assert.deepStrictEqual(JSON.parse(row.mm_fact_types), ['observation'], `${extId} fact_types`);
    }
  });

  it('node-scope template with attachments derives per attached entity', () => {
    const derived = deriveMentalModels({
      id: 1,
      is_template: true,
      derivation_scope: 'node',
      ext_id: 'entity-summary-{entity-id}',
      name: 'Entity summary',
      source_query: '',
      refresh_after_consolidation: false,
      refresh_mode: 'full',
      exclude_all_mental_models: false,
      exclude_mental_model_list: null,
      max_tokens: 2048,
      tags_match_mode: 'all_strict',
      tags: [],
      entities: [{ id: 99, name: 'some-entity', entity_id: 'ent-99' }],
    });
    assert.equal(derived.length, 1);
    assert.equal(derived[0].ext_id, 'entity-summary-ent-99');
  });

  it('node-scope template with no attachments derives nothing locally', () => {
    const derived = deriveMentalModels({
      id: 1,
      is_template: true,
      derivation_scope: 'node',
      ext_id: 'entity-summary-{entity-id}',
      name: 'Entity summary',
      source_query: '',
      refresh_after_consolidation: false,
      refresh_mode: 'full',
      exclude_all_mental_models: false,
      exclude_mental_model_list: null,
      max_tokens: 2048,
      tags_match_mode: 'all_strict',
      tags: [],
      entities: [],
    });
    assert.deepEqual(derived, []);
  });

  it('substitutes {entity-id} in derived user templates', () => {
    const { db } = getTestDb();
    const derived = deriveMentalModels(
      {
        id: 1,
        is_template: true,
        derivation_scope: 'node',
        ext_id: 'derived-{entity-id}',
        name: 'Derived {entity-name}',
        source_query: 'Tell me about {entity-id}',
        refresh_after_consolidation: false,
        refresh_mode: 'full',
        exclude_all_mental_models: false,
        exclude_mental_model_list: null,
        max_tokens: 2048,
        tags_match_mode: 'all_strict',
        tags: [],
        entities: [{ id: 99, name: 'some-entity', entity_id: 'ent-99' }],
      },
      { db }
    );
    assert.equal(derived.length, 1);
    assert.equal(derived[0].ext_id, 'derived-ent-99');
    assert.equal(derived[0].name, 'Derived some-entity');
    assert.equal(derived[0].source_query, 'Tell me about ent-99');
    db.close();
  });

  it('derives scope-none user templates per attached entity (legacy user_entity_derived behavior)', () => {
    const derived = deriveMentalModels({
      id: 2,
      is_template: true,
      derivation_scope: 'none',
      ext_id: 'billing-{entity-id}',
      name: 'Billing {entity-name}',
      source_query: 'Tell me about {entity-id}',
      refresh_after_consolidation: false,
      refresh_mode: 'full',
      exclude_all_mental_models: false,
      exclude_mental_model_list: null,
      max_tokens: 2048,
      tags_match_mode: 'all_strict',
      tags: [],
      entities: [{ id: 99, name: 'some-entity', entity_id: 'ent-99' }],
    });
    assert.equal(derived.length, 1);
    assert.equal(derived[0].ext_id, 'billing-ent-99');
    assert.equal(derived[0].is_derived, true);
  });

  it('edge-scope template without a db context derives nothing', () => {
    const derived = deriveMentalModels({
      id: 3,
      is_template: true,
      derivation_scope: 'edge',
      ext_id: 'edge-{source-id}|{target-id}',
      name: 'Edge {source-name}',
      source_query: 'q',
      refresh_after_consolidation: false,
      refresh_mode: 'full',
      exclude_all_mental_models: false,
      exclude_mental_model_list: null,
      max_tokens: 2048,
      tags_match_mode: 'all_strict',
      tags: [],
      entities: [],
    });
    assert.deepEqual(derived, []);
  });

  it('propagates template ext_id to derived rows', () => {
    const { db } = getTestDb();
    const derived = deriveMentalModels(
      {
        id: 1,
        is_template: true,
        derivation_scope: 'node',
        ext_id: 'derived-{entity-id}',
        name: 'Derived {entity-name}',
        source_query: 'Tell me about {entity-id}',
        refresh_after_consolidation: false,
        refresh_mode: 'full',
        exclude_all_mental_models: false,
        exclude_mental_model_list: null,
        max_tokens: 2048,
        tags_match_mode: 'all_strict',
        tags: [],
        entities: [{ id: 99, name: 'some-entity', entity_id: 'ent-99' }],
      },
      { db }
    );
    assert.equal(derived.length, 1);
    assert.equal(derived[0].model_ext_id, 'derived-{entity-id}');
    db.close();
  });
});
